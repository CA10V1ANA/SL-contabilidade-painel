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

CREATE TABLE IF NOT EXISTS sl_demo_recurrence (
    payer_id text PRIMARY KEY REFERENCES sl_demo_client(id),
    description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 120),
    amount bigint NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
    account_id text NOT NULL REFERENCES sl_demo_account(id),
    due_day smallint NOT NULL CHECK (due_day BETWEEN 1 AND 31),
    due_month_offset smallint NOT NULL DEFAULT 0 CHECK (due_month_offset IN (0, 1)),
    start_month text NOT NULL CHECK (start_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    active boolean NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sl_demo_recurrence
    ADD COLUMN IF NOT EXISTS due_month_offset smallint NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'sl_demo_recurrence'::regclass AND conname = 'sl_demo_recurrence_due_month_offset_check'
    ) THEN
        ALTER TABLE sl_demo_recurrence
            ADD CONSTRAINT sl_demo_recurrence_due_month_offset_check CHECK (due_month_offset IN (0, 1));
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS sl_demo_recurrence_emission (
    payer_id text NOT NULL REFERENCES sl_demo_recurrence(payer_id),
    competence text NOT NULL CHECK (competence ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    title_id text NOT NULL UNIQUE REFERENCES sl_demo_title(id),
    PRIMARY KEY (competence, payer_id)
);

CREATE TABLE IF NOT EXISTS sl_demo_collection_event (
    id text PRIMARY KEY,
    position integer NOT NULL CHECK (position >= 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ->> 'id' = id),
    title_id text GENERATED ALWAYS AS (payload ->> 'titleId') STORED NOT NULL REFERENCES sl_demo_title(id)
);

CREATE TABLE IF NOT EXISTS sl_demo_movement_attachment (
    movement_id text PRIMARY KEY REFERENCES sl_demo_movement(id),
    file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 180),
    media_type text NOT NULL CHECK (media_type IN ('application/pdf', 'image/png', 'image/jpeg')),
    data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 2097152),
    uploaded_by text NOT NULL,
    uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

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
ALTER TABLE sl_demo_recurrence ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_recurrence_emission ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_collection_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_demo_movement_attachment ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS sl_managed_finance (
    company_id text PRIMARY KEY REFERENCES sl_demo_client(id),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision BETWEEN 0 AND 9007199254740991),
    data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE sl_managed_finance ENABLE ROW LEVEL SECURITY;
