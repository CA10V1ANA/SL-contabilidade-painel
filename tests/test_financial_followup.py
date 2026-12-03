from base64 import b64encode
from unittest import TestCase

from pydantic import ValidationError

from backend import database, movement_attachments as attachments
from backend.models import CollectionEvent


class FinancialFollowupTests(TestCase):
    def test_rejects_attachment_with_wrong_signatures_and_oversize(self):
        for data, message in (
            (b'<html>arquivo incorreto</html>', 'formato'),
            (b'%PDF-' + b' ' * (attachments.MAX_FILE_BYTES - 4), '2 MB'),
        ):
            with self.subTest(message=message), self.assertRaisesRegex(database.InvalidSnapshot, message):
                payload = attachments.AttachmentUpload(
                    fileName='arquivo.pdf', mediaType='application/pdf', data=b64encode(data).decode(),
                )
                attachments.attachment_content(payload)

    def test_uses_safe_download_name_matching_the_validated_type(self):
        payload = attachments.AttachmentUpload(
            fileName='..\\recéibo\r\n.exe', mediaType='application/pdf', data=b64encode(b'%PDF-1.7').decode(),
        )
        name, contents = attachments.attachment_content(payload)
        self.assertEqual((name, contents), ('recéibo.pdf', b'%PDF-1.7'))
        self.assertEqual(
            attachments.content_disposition(name, payload.mediaType),
            'attachment; filename="comprovante.pdf"; filename*=UTF-8\'\'rec%C3%A9ibo.pdf',
        )

    def test_collection_dates_and_open_balance_are_required(self):
        previous = database._empty_state()['finance']
        previous['titles'].append({
            'id': 'titulo', 'direction': 'receber', 'issuedDate': '2026-12-01', 'amount': 1200,
        })
        actor = ('user-1', 'Equipe da SL', '2026-12-03T12:00:00.000Z')
        pending = {
            'id': 'contato', 'titleId': 'titulo', 'status': 'promised', 'note': '',
            'promiseDate': '2026-12-02', 'author': actor[1], 'createdAt': actor[2],
        }
        with self.assertRaisesRegex(ValidationError, 'data prometida'):
            CollectionEvent.model_validate({**pending, 'promiseDate': None})
        with self.assertRaisesRegex(database.InvalidSnapshot, 'hoje em diante'):
            database._stamp_collection_events(previous, {'collectionEvents': [pending]}, *actor, '2026-12-03')
        pending['promiseDate'] = '2026-12-03'
        previous['settlements'].append({
            'titleId': 'titulo', 'kind': 'settlement', 'date': '2026-12-03', 'amount': 1200,
        })
        with self.assertRaisesRegex(database.InvalidSnapshot, 'saldo em aberto'):
            database._stamp_collection_events(previous, {'collectionEvents': [pending]}, *actor, '2026-12-03')
