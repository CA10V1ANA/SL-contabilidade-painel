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

CREATE TABLE IF NOT EXISTS sl_user_session_v2 (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    user_id uuid NOT NULL REFERENCES sl_user_account(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    mfa_state text NOT NULL CHECK (mfa_state IN ('none', 'challenge', 'verified')),
    mfa_pending_secret bytea CHECK (mfa_pending_secret IS NULL OR mfa_state = 'challenge')
);

CREATE INDEX IF NOT EXISTS sl_user_session_v2_user_idx ON sl_user_session_v2 (user_id);
CREATE INDEX IF NOT EXISTS sl_user_session_v2_expiry_idx ON sl_user_session_v2 (expires_at);

CREATE TABLE IF NOT EXISTS sl_admin_mfa (
    user_id uuid PRIMARY KEY REFERENCES sl_user_account(id) ON DELETE CASCADE,
    sealed_secret bytea NOT NULL,
    last_counter bigint NOT NULL CHECK (last_counter >= 0)
);

CREATE TABLE IF NOT EXISTS sl_admin_mfa_recovery (
    user_id uuid NOT NULL REFERENCES sl_admin_mfa(user_id) ON DELETE CASCADE,
    code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
    PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE IF NOT EXISTS sl_auth_rate_limit (
    bucket bytea PRIMARY KEY CHECK (octet_length(bucket) = 32),
    attempts integer NOT NULL CHECK (attempts > 0),
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS sl_auth_rate_limit_expiry_idx ON sl_auth_rate_limit (expires_at);

ALTER TABLE sl_user_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_user_session_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_admin_mfa ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_admin_mfa_recovery ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_auth_rate_limit ENABLE ROW LEVEL SECURITY;
