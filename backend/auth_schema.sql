CREATE TABLE IF NOT EXISTS sl_user_account (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
    email text NOT NULL UNIQUE CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 254),
    password_hash text NOT NULL,
    role text NOT NULL CHECK (role IN ('admin', 'finance', 'operations', 'reader')),
    active boolean NOT NULL DEFAULT true,
    must_change_password boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sl_user_session_v3 (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    user_id uuid NOT NULL REFERENCES sl_user_account(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS sl_user_session_v3_user_idx ON sl_user_session_v3 (user_id);
CREATE INDEX IF NOT EXISTS sl_user_session_v3_expiry_idx ON sl_user_session_v3 (expires_at);

CREATE TABLE IF NOT EXISTS sl_auth_rate_limit (
    bucket bytea PRIMARY KEY CHECK (octet_length(bucket) = 32),
    attempts integer NOT NULL CHECK (attempts > 0),
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS sl_auth_rate_limit_expiry_idx ON sl_auth_rate_limit (expires_at);

ALTER TABLE sl_user_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_user_session_v3 ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_auth_rate_limit ENABLE ROW LEVEL SECURITY;
