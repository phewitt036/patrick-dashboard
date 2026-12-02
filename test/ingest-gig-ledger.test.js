// The gig-ledger doors in routes/ingest.js, against a real Postgres.
//
// gig-ledger mirrors Patrick's own shifts, trips and expenses here once a day,
// so everything below is about a mirror staying a mirror: a resend updates
// rather than duplicates, a trip lands on the shift gig-ledger says, nothing
// outside the gig-ledger- prefix can be touched, and dash time survives.
//
//   createdb gigledgertest
//   psql -d gigledgertest -f db/001_tables.sql ... -f db/014_shift_external_id.sql
//   DATABASE_URL=postgresql:///gigledgertest npm run test:ingest-gl
//
// Needs a scratch database with NO open shift in it. Writes data, does not clean up.

const express = require('express');
const { Pool } = require('pg');

const DB = process.env.DATABASE_URL;
if (!DB) {
  console.error('\n  DATABASE_URL must point at a scratch database with the schema applied.\n');
  process.exit(1);
}

const KEY = 'test-ingest-key-gl-41c7';
process.env.INGEST_KEY = KEY;

let pass = 0, fail = 0;
function check(label, ok, detail) {
  if (ok) { console.log(`PASS  ${label}`); pass++; }
  else { console.log(`FAIL  ${label}${detail ? `\n        ${detail}` : ''}`); fail++; }
}
const eq = (label, got, want) =>
  check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const run = Date.now().toString(36);
const gl = (kind, n) => `gig-ledger-${kind}-${run}${n}`;
const DAY = '2026-11-20';

(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/ingest', require('../routes/ingest'));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/ingest`;
  const db = new Pool({ connectionString: DB });

  const call = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${KEY}` },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: r.status, body: await r.json() };
  };
  const put = (p, b) => call('PUT', p, b);
  const del = (p) => call('DELETE', p);
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];

  const { rows: openNow } = await db.query(
    'select count(*)::int as n from daily_cash_flow where clock_in is not null and clock_out is null');
  if (openNow[0].n) {
    console.error('\n  This database already has an open shift. Use a fresh scratch database.\n');
    process.exit(1);
  }

  // --- shifts ---------------------------------------------------------------
  const S1 = gl('shift', 1);
  let r = await put(`/shifts/by-external/${S1}`, {
    shiftDate: DAY, clockIn: `${DAY}T14:00:00Z`, clockOut: `${DAY}T20:30:00Z`, totalShiftMiles: 88.4 });
  eq('a new shift answers 201', r.status, 201);
  eq('and says it was created', r.body.created, true);
  eq('with its hours', Number(r.body.shift.shift_hours), 6.5);

  r = await put(`/shifts/by-external/${S1}`, {
    shiftDate: DAY, clockIn: `${DAY}T14:00:00Z`, clockOut: `${DAY}T21:00:00Z`, totalShiftMiles: 90 });
  eq('the same shift again answers 200', r.status, 200);
  eq('and says it was updated', r.body.created, false);
  let row = await one('select count(*)::int as n, max(total_shift_miles)::float as m, max(shift_hours)::float as h from daily_cash_flow where external_id = $1', [S1]);
  eq('still one row', row.n, 1);
  eq('with the new miles', row.m, 90);
  eq('and the new clock-out', row.h, 7);

  // Dash time is Patforce's own; gig-ledger never sends it and must never erase it.
  await db.query(
    'update daily_cash_flow set doordash_dash_time_hours = 2.5, doordash_active_time_hours = 1.75 where external_id = $1', [S1]);
  await put(`/shifts/by-external/${S1}`, {
    shiftDate: DAY, clockIn: `${DAY}T14:00:00Z`, clockOut: `${DAY}T21:00:00Z`, totalShiftMiles: 90 });
  row = await one('select doordash_dash_time_hours::float as d, doordash_active_time_hours::float as a from daily_cash_flow where external_id = $1', [S1]);
  eq('dash time survives a shift update', row.d, 2.5);
  eq('active time survives too', row.a, 1.75);

  r = await put('/shifts/by-external/pixit-abc', { shiftDate: DAY });
  eq('an id without the gig-ledger- prefix is refused', r.status, 400);
  r = await put(`/shifts/by-external/${gl('shift', 'bad')}`, {
    shiftDate: DAY, clockIn: `${DAY}T20:00:00Z`, clockOut: `${DAY}T14:00:00Z` });
  eq('clock-out before clock-in is refused', r.status, 400);
  r = await put(`/shifts/by-external/${gl('shift', 'nodate')}`, { clockIn: `${DAY}T20:00:00Z` });
  eq('a shift with no date is refused', r.status, 400);

  // --- income ---------------------------------------------------------------
  // A typed-in shift whose window contains the trip's time. The ordinary push
  // would put the trip there; gig-ledger's word must win.
  const typed = await one(
    `insert into daily_cash_flow (weekly_cash_flow_id, shift_date, clock_in, clock_out)
     values ((select id from weekly_cash_flow order by id desc limit 1), $1, $2, $3) returning id`,
    [DAY, `${DAY}T15:00:00Z`, `${DAY}T16:00:00Z`]);
  const s1 = await one('select id from daily_cash_flow where external_id = $1', [S1]);

  const T1 = gl('trip', 1);
  const trip = {
    incomeDate: DAY, source: 'Uber', amount: 12.5, tips: 3, surgeBonus: 1.25, milesDriven: 6.2,
    timeTakenMinutes: 19, store: null, notes: 'test', occurredAt: `${DAY}T15:30:00Z`,
    isAirport: true, isReservation: false, uberLevel: 'UberX', uberPoints: 1, shiftExternalId: S1
  };
  r = await put(`/income/by-external/${T1}`, trip);
  eq('a new trip answers 201', r.status, 201);
  row = await one('select daily_cash_flow_id, total_earnings::float as t from income_record where external_id = $1', [T1]);
  eq('it lands on the shift gig-ledger named, not the one its time falls in', String(row.daily_cash_flow_id), String(s1.id));
  check('and not on the typed shift', String(row.daily_cash_flow_id) !== String(typed.id));
  eq('Patforce works out the total', row.t, 16.75);

  r = await put(`/income/by-external/${T1}`, { ...trip, amount: 14, occurredAt: null, isAirport: false, uberPoints: null });
  eq('the same trip again answers 200', r.status, 200);
  row = await one(
    'select count(*)::int as n, max(amount)::float as a, bool_or(occurred_at is not null) as t, bool_or(is_airport) as air, max(uber_points) as p from income_record where external_id = $1', [T1]);
  eq('still one row', row.n, 1);
  eq('with the new amount', row.a, 14);
  eq('a time sent as null is cleared', row.t, false);
  eq('an airport flag sent as false is cleared', row.air, false);
  eq('points sent as null are cleared', row.p, null);

  r = await put(`/income/by-external/${gl('trip', 2)}`, { ...trip, shiftExternalId: gl('shift', 'missing') });
  eq('a trip naming a shift that was never sent is refused', r.status, 400);
  eq('and says which field', r.body.field, 'shiftExternalId');
  row = await one('select count(*)::int as n from income_record where external_id = $1', [gl('trip', 2)]);
  eq('and nothing was written', row.n, 0);

  r = await put(`/income/by-external/${gl('trip', 3)}`, { ...trip, shiftExternalId: 'pixit-x' });
  eq('a shiftExternalId without the prefix is refused', r.status, 400);

  r = await put(`/income/by-external/${gl('trip', 4)}`, { ...trip, source: 'Doordash', uberLevel: null, uberPoints: 2 });
  eq('the usual rules still apply (no Uber points on DoorDash)', r.status, 400);

  // Two sends of the same new trip at once must not make two rows.
  const T5 = gl('trip', 5);
  const both = await Promise.all([put(`/income/by-external/${T5}`, trip), put(`/income/by-external/${T5}`, trip)]);
  row = await one('select count(*)::int as n from income_record where external_id = $1', [T5]);
  eq('two sends at the same moment make one row', row.n, 1);
  eq('one answers created, one updated', both.map(b => b.status).sort(), [200, 201]);

  // --- expenses -------------------------------------------------------------
  const E1 = gl('expense', 1);
  const exp = { expenseDate: DAY, amount: 9.4, type: 'Charging', typeExplanation: null, store: 'Tesla', shiftExternalId: S1 };
  r = await put(`/expenses/by-external/${E1}`, exp);
  eq('a new expense answers 201', r.status, 201);
  r = await put(`/expenses/by-external/${E1}`, { ...exp, amount: 10.1, type: 'Other', typeExplanation: 'Gas' });
  eq('the same expense again answers 200', r.status, 200);
  row = await one('select count(*)::int as n, max(amount)::float as a, max(type) as t, max(daily_cash_flow_id) as s from expense_record where external_id = $1', [E1]);
  eq('still one expense', row.n, 1);
  eq('updated', [row.a, row.t], [10.1, 'Other']);
  eq('on the named shift', String(row.s), String(s1.id));

  // --- listing --------------------------------------------------------------
  r = await call('GET', `/external?prefix=gig-ledger-shift-${run}&from=${DAY}`);
  eq('the listing answers', r.status, 200);
  check('it lists the shift', r.body.shifts.includes(S1), JSON.stringify(r.body));
  r = await call('GET', `/external?prefix=gig-ledger-&from=${DAY}`);
  check('it lists trips', r.body.income.includes(T1) && r.body.income.includes(T5));
  check('and expenses', r.body.expenses.includes(E1));
  r = await call('GET', '/external?prefix=gig-ledger-&from=2026-11-21');
  check('from leaves out earlier days', !r.body.income.includes(T1) && !r.body.shifts.includes(S1));
  r = await call('GET', '/external?prefix=pixit-');
  eq('the listing only answers for gig-ledger ids', r.status, 400);

  // --- deletes --------------------------------------------------------------
  r = await del(`/shifts/by-external/${S1}`);
  eq('a shift with records on it is not deleted', r.status, 409);
  eq('and says what is on it', [r.body.income, r.body.expenses], [2, 1]);

  r = await del('/income/by-external/pixit-123-0');
  eq('a Pixit record cannot be deleted here', r.status, 400);

  eq('trip delete', (await del(`/income/by-external/${T1}`)).status, 200);
  eq('second trip delete', (await del(`/income/by-external/${T5}`)).status, 200);
  eq('expense delete', (await del(`/expenses/by-external/${E1}`)).status, 200);
  eq('deleting it again is a 404', (await del(`/expenses/by-external/${E1}`)).status, 404);
  r = await del(`/shifts/by-external/${S1}`);
  eq('an empty shift with dash time on it is not deleted', r.status, 409);
  eq('and says why', r.body.dashTime, true);
  row = await one('select count(*)::int as n from daily_cash_flow where external_id = $1', [S1]);
  eq('the shift and its dash time are still there', row.n, 1);
  await db.query(
    'update daily_cash_flow set doordash_dash_time_hours = 0, doordash_active_time_hours = null where external_id = $1', [S1]);
  eq('once the dash time is cleared the empty shift can go', (await del(`/shifts/by-external/${S1}`)).status, 200);
  row = await one('select count(*)::int as n from daily_cash_flow where id = $1', [typed.id]);
  eq('the typed-in shift is untouched', row.n, 1);

  // --- one open shift -------------------------------------------------------
  const O1 = gl('shift', 'open1'), O2 = gl('shift', 'open2');
  r = await put(`/shifts/by-external/${O1}`, { shiftDate: '2026-11-21', clockIn: '2026-11-21T14:00:00Z', clockOut: null });
  eq('an open shift can be sent', r.status, 201);
  r = await put(`/shifts/by-external/${O2}`, { shiftDate: '2026-11-22', clockIn: '2026-11-22T14:00:00Z' });
  eq('a second open shift answers 409', r.status, 409);
  eq('naming the one in the way', r.body.openShiftExternalId, O1);

  // A record pushed the old way for today, while gig-ledger's shift from an
  // earlier day is still open. Patforce used to close the open shift at its own
  // clock-in (zero hours); a gig-ledger shift must be left alone instead.
  const todayChicago = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  r = await call('POST', '/income', { incomeDate: todayChicago, source: 'Uber', amount: 4, externalId: `px-today-${run}` });
  eq('a push for today still lands', r.status, 201);
  row = await one('select clock_out from daily_cash_flow where external_id = $1', [O1]);
  eq('the open gig-ledger shift is not closed', row.clock_out, null);
  row = await one(
    `select d.clock_in, d.external_id from income_record i join daily_cash_flow d on d.id = i.daily_cash_flow_id
      where i.external_id = $1`, [`px-today-${run}`]);
  eq('the record gets an untimed shift of its own', [row.clock_in, row.external_id], [null, null]);
  r = await put(`/shifts/by-external/${O1}`, { shiftDate: '2026-11-21', clockIn: '2026-11-21T14:00:00Z', clockOut: '2026-11-21T22:00:00Z' });
  eq('closing the first answers 200', r.status, 200);
  r = await put(`/shifts/by-external/${O2}`, { shiftDate: '2026-11-22', clockIn: '2026-11-22T14:00:00Z' });
  eq('then the second can open', r.status, 201);
  await del(`/shifts/by-external/${O1}`);
  await del(`/shifts/by-external/${O2}`);

  // --- the old doors are unchanged -------------------------------------------
  r = await call('POST', '/income', { incomeDate: '2026-11-23', source: 'Uber', amount: 5, externalId: `px-${run}` });
  check('a Pixit-style push still works', r.status === 201, JSON.stringify(r.body));

  server.close();
  await db.end();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
