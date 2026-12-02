CREATE TABLE IF NOT EXISTS sl_user_password_reset (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    user_id uuid NOT NULL REFERENCES sl_user_account(id) ON DELETE CASCADE,
    password_fingerprint bytea NOT NULL CHECK (octet_length(password_fingerprint) = 32),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS sl_user_password_reset_user_idx ON sl_user_password_reset (user_id);
CREATE INDEX IF NOT EXISTS sl_user_password_reset_expiry_idx ON sl_user_password_reset (expires_at);

ALTER TABLE sl_user_password_reset ENABLE ROW LEVEL SECURITY;
