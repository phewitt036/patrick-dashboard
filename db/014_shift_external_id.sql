-- Shifts pushed from gig-ledger.
--
-- Patrick moved from Pixit to gig-ledger (2026-12-01) and gig-ledger keeps its
-- own shifts, clocked in and out on the phone. Those times are the truth for
-- every day from 2026-11-01, so gig-ledger sends its shifts here rather than
-- letting the ingest invent them from the first delivery of the day. Each one
-- carries gig-ledger's id, the same idea as income/expense external_id (003):
-- a resend updates the shift instead of making a second one.
--
-- Nullable, so every typed-in and imported shift is left alone.

begin;

alter table daily_cash_flow add column if not exists external_id text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'daily_cash_flow_external_id_key') then
    alter table daily_cash_flow add constraint daily_cash_flow_external_id_key unique (external_id);
  end if;
end $$;

comment on column daily_cash_flow.external_id is
  'Stable id from the system that pushed this shift (gig-ledger-shift-<id>). Null for shifts typed here or imported.';

commit;
