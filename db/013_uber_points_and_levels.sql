-- ---------------------------------------------------------------------------
-- Uber Pro points, and Uber level as a picklist
-- ---------------------------------------------------------------------------
-- Every Uber receipt says how many Uber Pro points the trip earned ("1 point
-- earned"), and nothing recorded it. Points decide his Pro tier, and the tier
-- pays his tuition, so they are worth having per trip. Pixit reads the line;
-- the record form takes it by hand for anything older.
--
-- Uber level was free text, which is how "Cancellation Fee" got into it. It is
-- now one of a fixed list, checked here and in incomeFields (routes/records.js,
-- UBER_LEVELS) - the two lists must match. Every value already stored was on the
-- list when this was written, so nothing is rewritten. "Cancellation Fee" stays
-- a choice by Patrick's decision (2026-11-03): it is not a ride level, but it is
-- how those eight records are told apart.

alter table income_record
  add column if not exists uber_points integer;

comment on column income_record.uber_points is
  'Uber Pro points the trip earned, from the receipt''s "N point(s) earned" line. Null when not recorded.';

-- Blank and null meant the same thing to every report (011 and 012 nullif it);
-- the constraint below would reject a blank, so blanks become null first.
update income_record set uber_level = null where uber_level = '';

alter table income_record
  drop constraint if exists income_uber_level_valid,
  add constraint income_uber_level_valid check (uber_level is null or uber_level in (
    'UberX', 'UberX Priority', 'Comfort', 'Comfort Electric', 'Share',
    'Business Comfort', 'VIP', 'Cancellation Fee')),
  drop constraint if exists income_uber_points_valid,
  add constraint income_uber_points_valid check (uber_points is null or uber_points >= 0),
  -- Uber Eats deliveries earn Pro points too; DoorDash has no such thing.
  drop constraint if exists income_uber_points_requires_uber,
  add constraint income_uber_points_requires_uber
    check (uber_points is null or source in ('Uber', 'Uber Eats'));

-- r.* in v_income_record is frozen when the view is made (see 010), so a new
-- column only reaches it by rebuilding. The body is 010's, unchanged.
drop view if exists v_income_record;
create view v_income_record as
select
  r.*,
  case when coalesce(r.miles_driven, 0) > 0
       then round(r.total_earnings / r.miles_driven, 2) else 0 end as earnings_per_mile,
  case when coalesce(r.total_miles, 0) > 0
       then round(r.total_earnings / r.total_miles, 2) else 0 end  as true_earnings_per_mile,
  case when r.source in ('Uber', 'Uber Eats') then coalesce(r.amount, 0) else 0 end as uber_pay,
  case when r.source in ('Uber', 'Uber Eats') then coalesce(r.tips, 0)   else 0 end as uber_tips,
  case when r.source = 'Doordash' then coalesce(r.amount, 0) else 0 end             as doordash_pay,
  case when r.source = 'Doordash' then coalesce(r.tips, 0)   else 0 end             as doordash_tips,
  round(coalesce(r.time_taken_minutes, 0) / 60.0, 2) as time_taken_hours
from income_record r;
