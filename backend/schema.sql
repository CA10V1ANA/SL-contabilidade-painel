CREATE TABLE IF NOT EXISTS sl_demo_revision (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision BETWEEN 0 AND 9007199254740991),
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO sl_demo_revision (singleton) VALUES (true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS sl_demo_client (
    id text PRIMARY KEY,
    position integer NOT NULL CHECK (position >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ->> 'id' = id)
);

CREATE TABLE IF NOT EXISTS sl_demo_service (
    id text PRIMARY KEY,
    position integer NOT NULL CHECK (position >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ->> 'id' = id)
);

CREATE TABLE IF NOT EXISTS sl_demo_process (
    id text PRIMARY KEY,
    position integer NOT NULL CHECK (position >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ->> 'id' = id),
    client_id text GENERATED ALWAYS AS (payload ->> 'clientId') STORED NOT NULL REFERENCES sl_demo_client(id),
    service_id text GENERATED ALWAYS AS (payload ->> 'typeId') STORED NOT NULL REFERENCES sl_demo_service(id),
    UNIQUE (id, client_id)
);

CREATE TABLE IF NOT EXISTS sl_demo_task (
    id text PRIMARY KEY,
    position integer NOT NULL CHECK (position >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ->> 'id' = id),
    client_id text GENERATED ALWAYS AS (payload ->> 'clientId') STORED REFERENCES sl_demo_client(id)
);

CREATE TABLE IF NOT EXISTS sl_demo_account (
    id text PRIMARY KEY,
    position integer NOT NULL CHECK (position >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ->> 'id' = id),
    opening_balance bigint GENERATED ALWAYS AS ((payload ->> 'openingBalance')::bigint) STORED
        CHECK (opening_balance BETWEEN -9007199254740991 AND 9007199254740991)
);

CREATE TABLE IF NOT EXISTS sl_demo_title (
    id text PRIMARY KEY,
    position integer NOT NULL CHECK (position >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ->> 'id' = id),
    account_id text GENERATED ALWAYS AS (payload ->> 'accountId') STORED NOT NULL REFERENCES sl_demo_account(id),
    client_id text GENERATED ALWAYS AS (payload ->> 'clientId') STORED REFERENCES sl_demo_client(id),
    process_id text GENERATED ALWAYS AS (payload ->> 'serviceId') STORED REFERENCES sl_demo_process(id),
    direction text GENERATED ALWAYS AS (payload ->> 'direction') STORED NOT NULL CHECK (direction IN ('receber', 'pagar')),
    amount bigint GENERATED ALWAYS AS ((payload ->> 'amount')::bigint) STORED NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
    FOREIGN KEY (process_id, client_id) REFERENCES sl_demo_process(id, client_id),
    CHECK (process_id IS NULL OR client_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS sl_demo_movement (
    id text PRIMARY KEY,
    position integer NOT NULL CHECK (position >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ->> 'id' = id),
    title_id text GENERATED ALWAYS AS (payload ->> 'titleId') STORED NOT NULL REFERENCES sl_demo_title(id),
    account_id text GENERATED ALWAYS AS (payload ->> 'accountId') STORED NOT NULL REFERENCES sl_demo_account(id),
    kind text GENERATED ALWAYS AS (payload ->> 'kind') STORED NOT NULL CHECK (kind IN ('settlement', 'reversal')),
    amount bigint GENERATED ALWAYS AS ((payload ->> 'amount')::bigint) STORED NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
    original_id text GENERATED ALWAYS AS (payload ->> 'originalId') STORED UNIQUE REFERENCES sl_demo_movement(id),
    CHECK ((kind = 'reversal') = (original_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS sl_demo_audit (
    id text PRIMARY KEY,
    position integer NOT NULL CHECK (position >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ->> 'id' = id),
    title_id text GENERATED ALWAYS AS (payload ->> 'titleId') STORED NOT NULL REFERENCES sl_demo_title(id),
    movement_id text GENERATED ALWAYS AS (payload ->> 'movementId') STORED REFERENCES sl_demo_movement(id),
    action text GENERATED ALWAYS AS (payload ->> 'action') STORED NOT NULL,
    request_id text GENERATED ALWAYS AS (payload ->> 'requestId') STORED UNIQUE,
    UNIQUE NULLS NOT DISTINCT (action, title_id, movement_id)
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'sl_demo_audit'::regclass AND conname = 'sl_demo_audit_event_check'
    ) THEN
        ALTER TABLE sl_demo_audit
            DROP CONSTRAINT IF EXISTS sl_demo_audit_action_check,
            DROP CONSTRAINT IF EXISTS sl_demo_audit_check1,
            ADD CONSTRAINT sl_demo_audit_event_check CHECK (
                (action IN ('title-created', 'title-cancelled') AND movement_id IS NULL)
                OR (action IN ('settlement-created', 'settlement-reversed', 'settlement-reconciled') AND movement_id IS NOT NULL)
            );
    END IF;
END $$;

-- A API FastAPI usa a conexão do proprietário das tabelas. A Data API não tem políticas de acesso.
ALTER TABLE sl_demo_revision ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_client ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_service ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_process ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_task ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_title ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_movement ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_audit ENABLE ROW LEVEL SECURITY;
