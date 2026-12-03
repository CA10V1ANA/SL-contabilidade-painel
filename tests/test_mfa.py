from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

import pyotp
from cryptography.fernet import Fernet
from fastapi import HTTPException

from backend import mfa


class MfaTests(TestCase):
    def test_totp_matches_rfc_time_step_with_six_digits_and_rejects_replay(self):
        secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
        with patch('backend.mfa.time.time', return_value=59):
            self.assertEqual(mfa.match_totp(secret, '287082'), 1)
            self.assertIsNone(mfa.match_totp(secret, '287082', last_counter=1))
            self.assertIsNone(mfa.match_totp(secret, '94287082'))

    def test_totp_tolerates_one_step_and_rejects_older_codes(self):
        secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
        otp = pyotp.TOTP(secret)
        with patch('backend.mfa.time.time', return_value=3_000):
            self.assertEqual(mfa.match_totp(secret, otp.generate_otp(99)), 99)
            self.assertEqual(mfa.match_totp(secret, otp.generate_otp(101)), 101)
            self.assertIsNone(mfa.match_totp(secret, otp.generate_otp(98)))

    def test_secret_is_bound_to_admin_and_cipher(self):
        cipher = Fernet(Fernet.generate_key())
        admin, other = uuid4(), uuid4()
        secret = mfa.new_secret()
        sealed = mfa.seal_secret(cipher, admin, secret)
        self.assertNotIn(secret.encode(), sealed)
        self.assertEqual(mfa.open_secret(cipher, admin, sealed), secret)
        with self.assertRaises(HTTPException) as mismatch:
            mfa.open_secret(cipher, other, sealed)
        self.assertEqual(mismatch.exception.status_code, 503)

    def test_recovery_codes_are_single_digest_format(self):
        codes = mfa.recovery_codes()
        self.assertEqual(len(set(codes)), 8)
        for code in codes:
            self.assertRegex(code, r'^(?:[0-9A-F]{5}-){3}[0-9A-F]{5}$')
            digest = mfa.recovery_digest(code)
            self.assertEqual(len(digest or b''), 32)
            self.assertEqual(mfa.recovery_digest(code.lower().replace('-', ' ')), digest)
        self.assertIsNone(mfa.recovery_digest('123456'))

    def test_invalid_mfa_key_returns_safe_configuration_error(self):
        with patch.dict('os.environ', {'SL_MFA_ENCRYPTION_KEY': 'invalid'}), self.assertRaises(HTTPException) as error:
            mfa.configured_cipher()
        self.assertEqual(error.exception.status_code, 503)
