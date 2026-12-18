-- Raba persistent service state.
--
-- The Raba service API keeps its data (groups, payslips, runs, ledger,
-- wallet auto top-up records, spent ledger, used signatures) in one JSON row
-- in this table, upserted on every save. Wallet TUSD balance is never
-- stored here as truth: it is read live from CKB testnet xUDT cells on
-- every wallet request. Only the spent guard (TUSD already committed
-- to own groups) lives in the state, so the same on-chain coins cannot
-- be counted twice.
--
-- Access is service only. Row level security is on, there are no
-- policies, and anon and authenticated have no grants. Only the
-- service role, used by the Raba service through its host environment,
-- can read or write. No secret belongs in this file.
--
-- The table is raba prefixed so it can live in an existing Supabase
-- project beside other products without touching their tables.

create table if not exists public.raba_state (
  id text primary key,
  state jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists raba_state_updated_at_idx
  on public.raba_state (updated_at desc);

alter table public.raba_state enable row level security;

revoke all on public.raba_state from anon, authenticated;
grant all on public.raba_state to service_role;

-- PostgREST picks up the new table.
notify pgrst, 'reload schema';

-- Current backend address for the fixed public proxy.
-- supabase/functions/raba-api forwards site calls to this address.
-- The supervisor updates the row when the tunnel address rotates,
-- so the site keeps one fixed address and rotation needs no push.
create table if not exists public.raba_backend (
  id text primary key,
  url text not null,
  updated_at timestamptz not null default now()
);

alter table public.raba_backend enable row level security;

revoke all on public.raba_backend from anon, authenticated;
grant all on public.raba_backend to service_role;

notify pgrst, 'reload schema';
