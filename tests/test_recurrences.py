from datetime import date
from unittest import TestCase

from backend import database, recurrences
from backend.models import Snapshot


class RecurrencesTests(TestCase):
    def setUp(self):
        self.state = database._empty_state()
        self.payer = {'id': 'payer', 'name': 'Empresa pagadora', 'status': 'active'}
        self.state['operations']['clients'].append(self.payer)
        self.state['finance']['accounts'].extend([
            {'id': 'principal', 'name': 'Conta principal', 'openingDate': '2026-01-01', 'openingBalance': 0},
            {'id': 'caixa', 'name': 'Caixa', 'openingDate': '2026-01-01', 'openingBalance': 0},
        ])
        self.rule = {
            'payerId': 'payer', 'description': 'Honorários mensais', 'amount': 75_000,
            'accountId': 'principal', 'dueDay': 31, 'startMonth': '2026-02', 'active': True,
        }

    def test_short_month_produces_a_normal_receivable_and_audit(self):
        finance = self.state['finance']
        rows = recurrences._preview_rows(self.state, [self.rule], {}, '2026-02')
        self.assertEqual((rows[0]['status'], rows[0]['dueDate']), ('ready', '2026-02-28'))
        titles, audit, emissions = recurrences._build_titles(
            finance, {'payer': self.payer}, {'payer': self.rule}, rows, date(2026, 2, 1), '2026-02',
        )
        requested = {**finance, 'titles': titles, 'audit': audit}
        stamp = ('financeiro-1', 'Financeiro', '2026-02-01T12:00:00.000Z')
        with self.assertRaisesRegex(database.InvalidSnapshot, 'revisão do lote'):
            database._stamp_finance(finance, requested, *stamp)
        database._stamp_finance(finance, requested, *stamp, recurrence=True)
        snapshot = Snapshot.model_validate({**self.state, 'finance': requested})
        self.assertEqual(snapshot.finance.titles[0].clientId, 'payer')
        self.assertEqual(snapshot.finance.audit[0].authorUserId, 'financeiro-1')
        self.assertEqual(emissions, [('payer', '2026-02', snapshot.finance.titles[0].id)])

    def test_manual_match_uses_own_payer_and_month_even_with_different_account_and_amount(self):
        original = {
            'id': 'manual-1', 'direction': 'receber', 'accountId': 'caixa', 'amount': 45_000,
            'clientId': 'payer', 'dueDate': '2026-03-01', 'competence': '2026-02',
            'category': recurrences.MONTHLY_CATEGORY,
        }
        self.state['finance']['titles'].append(original)
        [blocked] = recurrences._preview_rows(self.state, [self.rule], {}, '2026-02')
        self.assertEqual((blocked['status'], blocked['titleId'], blocked['amount']), ('manual', 'manual-1', 45_000))

        changed = {**original, 'id': 'correction-1', 'amount': 67_000, 'category': 'Outras receitas'}
        self.state['finance']['titles'].append(changed)
        self.state['finance']['audit'].append({
            'action': 'title-cancelled', 'titleId': 'manual-1', 'replacementTitleId': 'correction-1',
        })
        [issued] = recurrences._preview_rows(self.state, [{**self.rule, 'active': False}], {'payer': 'manual-1'}, '2026-02')
        self.assertEqual((issued['status'], issued['titleId'], issued['amount']), ('issued', 'correction-1', 67_000))

    def test_linked_company_is_ineligible_and_month_selection_handles_future_window(self):
        self.payer['billingCompanyId'] = 'other'
        [blocked] = recurrences._preview_rows(self.state, [self.rule], {}, '2026-02')
        self.assertEqual(blocked['status'], 'unavailable')
        recurrences._validate_competence('2026-12', date(2026, 12, 31))
        recurrences._validate_competence('2027-01', date(2026, 12, 31))
        recurrences._validate_competence('2027-12', date(2026, 12, 31))
        recurrences._validate_competence('2027-01', date(2026, 7, 12))
        for invalid in ('2026-11', '2028-01'):
            with self.subTest(invalid=invalid), self.assertRaises(database.InvalidSnapshot):
                recurrences._validate_competence(invalid, date(2026, 12, 31))

    def test_next_month_due_offset_computes_payment_in_following_month(self):
        next_month_rule = {**self.rule, 'dueDay': 10, 'dueMonthOffset': 1, 'startMonth': '2026-12'}
        [december_row] = recurrences._preview_rows(self.state, [next_month_rule], {}, '2026-12')
        self.assertEqual((december_row['status'], december_row['dueDate']), ('ready', '2027-01-10'))

        short_february_rule = {**self.rule, 'dueDay': 31, 'dueMonthOffset': 1, 'startMonth': '2026-12'}
        [january_row] = recurrences._preview_rows(self.state, [short_february_rule], {}, '2027-01')
        self.assertEqual((january_row['status'], january_row['dueDate']), ('ready', '2027-02-28'))
