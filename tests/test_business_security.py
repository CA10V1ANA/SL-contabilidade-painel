from copy import deepcopy
from unittest import TestCase

from pydantic import ValidationError

from backend.database import ImmutableHistory, InvalidSnapshot, _remove_title_from_finance, _stamp_finance, _stamp_operations
from backend.models import Operations, OperationsWrite, Snapshot
from backend.seed_demo import generate_snapshot


class BusinessSecurityTest(TestCase):
    actor = ('operator-1', 'Pessoa responsável', '2026-12-02T13:00:00.000Z')

    @classmethod
    def setUpClass(cls):
        cls.fixture = generate_snapshot()

    def test_demo_keeps_existing_record_shape(self):
        parsed = Snapshot.model_validate(self.fixture)
        self.assertEqual(parsed.model_dump(exclude_unset=True), self.fixture)

    def test_client_name_and_optional_fields_are_typed(self):
        operations = deepcopy(self.fixture['operations'])
        del operations['clients'][0]['name']
        operations['clients'][0]['unexpected'] = 'campo fora do cadastro'
        with self.assertRaises(ValidationError) as raised:
            Operations.model_validate(operations)
        errors = {error['loc']: error['type'] for error in raised.exception.errors()}
        self.assertEqual(errors[('clients', 0, 'name')], 'missing')
        self.assertEqual(errors[('clients', 0, 'unexpected')], 'extra_forbidden')

    def test_company_registration_fields_round_trip_with_older_records(self):
        snapshot = deepcopy(self.fixture)
        fields = {
            'tradeName': 'Empresa Exemplo', 'municipality': 'Município Exemplo',
            'taxRegime': 'NORMAL', 'collectionOwner': 'Sandro Lima',
        }
        snapshot['operations']['clients'][0].update(fields)
        snapshot['operations']['clients'][1]['taxRegime'] = ''
        snapshot['operations']['clients'][1].pop('collectionOwner', None)
        write = OperationsWrite.model_validate({'revision': 1, 'data': snapshot['operations']})

        saved = {**snapshot, 'operations': write.data.model_dump(mode='json', exclude_unset=True)}
        self.assertEqual(Snapshot.model_validate(saved).model_dump(exclude_unset=True), snapshot)

    def test_billing_company_must_exist_and_links_cannot_cycle(self):
        previous = self.fixture['operations']
        for payer in ('empresa-ausente', 'brisa'):
            with self.subTest(payer=payer):
                requested = deepcopy(previous)
                company = next(item for item in requested['clients'] if item['id'] == 'nexo')
                company['billingCompanyId'] = payer
                with self.assertRaises(InvalidSnapshot):
                    _stamp_operations(previous, requested, *self.actor)

    def test_checklist_stages_and_history_are_checked_on_server(self):
        previous = self.fixture['operations']
        requested = deepcopy(previous)
        item = next(item for item in requested['processes'][0]['checklist'] if item['status'] == 'requested')
        item['status'] = 'approved'
        with self.assertRaisesRegex(InvalidSnapshot, 'situação do item'):
            _stamp_operations(previous, requested, *self.actor)

        item['status'] = 'received'
        item['history'].append({
            'description': 'Recebido', 'details': '', 'actor': 'Nome da interface', 'at': '2026-12-02T12:00:00.000Z',
        })
        _stamp_operations(previous, requested, *self.actor)
        self.assertEqual((item['history'][0]['actorUserId'], item['history'][0]['actor'], item['history'][0]['at']), self.actor)

    def test_reversed_movement_cannot_receive_new_reconciliation(self):
        previous = deepcopy(self.fixture['finance'])
        movement = next(item for item in previous['settlements'] if not item.get('reconciledDate'))
        previous['settlements'].append({
            **movement, 'id': 'estorno-teste', 'kind': 'reversal', 'originalId': movement['id'], 'reason': 'Correção',
        })
        requested = deepcopy(previous)
        changed = next(item for item in requested['settlements'] if item['id'] == movement['id'])
        changed.update(reconciledDate=movement['date'], reconciledBy=self.actor[1])
        with self.assertRaisesRegex(InvalidSnapshot, 'baixa estornada'):
            _stamp_finance(previous, requested, *self.actor)

    def test_existing_financial_audit_is_immutable(self):
        previous = self.fixture['finance']
        requested = deepcopy(previous)
        requested['audit'][0]['author'] = 'Outra pessoa'
        with self.assertRaises(ImmutableHistory):
            _stamp_finance(previous, requested, *self.actor)

    def test_remove_title_requires_no_active_settlements_and_produces_valid_snapshot(self):
        snapshot = deepcopy(self.fixture)
        finance = snapshot['finance']
        settled_id = 'sl-1048'
        with self.assertRaisesRegex(InvalidSnapshot, 'baixas ativas'):
            _remove_title_from_finance(finance, settled_id)

        unsettled = next(
            title['id'] for title in finance['titles']
            if not any(movement['titleId'] == title['id'] for movement in finance['settlements'])
        )
        finance['collectionEvents'].append({
            'id': 'col-delete-test', 'titleId': unsettled, 'status': 'contacted', 'note': 'Contato teste',
            'author': 'Equipe SL', 'createdAt': '2026-12-02T13:00:00.000Z',
        })
        cleaned = _remove_title_from_finance(finance, unsettled)
        self.assertIsNotNone(cleaned)
        self.assertFalse(any(title['id'] == unsettled for title in cleaned['titles']))
        self.assertFalse(any(event['titleId'] == unsettled for event in cleaned['audit']))
        self.assertFalse(any(event['titleId'] == unsettled for event in cleaned['collectionEvents']))
        Snapshot.model_validate({**snapshot, 'finance': cleaned})

        self.assertIsNone(_remove_title_from_finance(finance, 'titulo-inexistente'))
