// GET /api/records/report - the redesigned Report tab's one call
// (PLAN-patforce-redesign.md, step A2).
//
// Two halves. The date rules (which days a report covers and what it is compared
// with) are checked against fixed "todays" with no database. The figures are
// checked against two invented weeks written straight into a SCRATCH database:
// every number below is worked out by hand in the comments, and the cards must
// match /period exactly, because the new page must not show different numbers
// from the old one.
//
//   DATABASE_URL=postgresql:///gigreport npm run test:report

const express = require('express');
const { Pool } = require('pg');

const DB = process.env.DATABASE_URL;
if (!DB) {
  console.error('\n  DATABASE_URL must point at a scratch database with the schema applied.\n');
  process.exit(1);
}

let pass = 0, fail = 0;
const check = (label, ok, detail) => {
  if (ok) { console.log(`PASS  ${label}`); pass++; }
  else { console.log(`FAIL  ${label}${detail ? `\n        ${detail}` : ''}`); fail++; }
};
const eq = (label, got, want) =>
  check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

(async () => {
  const records = require('../routes/records');
  const { reportRange } = records;

  console.log('--- which days, compared with which ---');
  let r = await reportRange({ preset: 'this-week' }, '2025-10-15');
  eq('this week on a Wednesday starts Monday', [r.start, r.end, r.through, r.elapsedDays], ['2025-10-13', '2025-10-19', '2025-10-15', 3]);
  eq('... and is compared with the same 3 days of last week', r.prior,
     { start: '2025-10-06', end: '2025-10-08', label: 'the same 3 days of last week' });
  eq('... one point per day so far', r.buckets.map(b => b.from), ['2025-10-13', '2025-10-14', '2025-10-15']);

  r = await reportRange({ preset: 'this-week' }, '2025-10-19');
  eq('a whole week is compared with the whole week before', r.prior,
     { start: '2025-10-06', end: '2025-10-12', label: 'last week' });

  r = await reportRange({ preset: 'today' }, '2025-10-15');
  eq('today is that one day, against the same weekday a week before',
     [r.grain, r.label, r.start, r.end, r.elapsedDays, r.prior],
     ['day', 'Today', '2025-10-15', '2025-10-15', 1,
      { start: '2025-10-08', end: '2025-10-08', label: 'the same weekday a week before' }]);

  r = await reportRange({ preset: 'last-week' }, '2025-10-15');
  eq('last week', [r.start, r.end, r.elapsedDays, r.prior.start, r.prior.end, r.prior.label],
     ['2025-10-06', '2025-10-12', 7, '2025-09-29', '2025-10-05', 'the week before']);

  r = await reportRange({ preset: 'this-month' }, '2025-10-15');
  eq('15 days into a month: the same 15 days of last month', r.prior,
     { start: '2025-09-01', end: '2025-09-15', label: 'the same 15 days of last month' });
  eq('... one point per week, cut to the month and to today',
     r.buckets.map(b => [b.from, b.to]),
     [['2025-10-01', '2025-10-05'], ['2025-10-06', '2025-10-12'], ['2025-10-13', '2025-10-15']]);

  r = await reportRange({ preset: 'this-month' }, '2025-10-31');
  eq('the 31st cannot spill past a 30-day month', [r.prior.start, r.prior.end, r.prior.label],
     ['2025-09-01', '2025-09-30', 'last month']);

  r = await reportRange({ preset: 'this-month' }, '2025-03-30');
  eq('... nor past February', [r.prior.start, r.prior.end], ['2025-02-01', '2025-02-28']);

  r = await reportRange({ grain: 'day', date: '2025-10-15' }, '2025-12-01');
  eq('a day is set against the same weekday a week before', [r.prior.start, r.prior.end, r.label],
     ['2025-10-08', '2025-10-08', 'Wed, Oct 15, 2025']);
  eq('... and its line is the seven days up to it', [r.buckets.length, r.buckets[0].from, r.buckets[6].from],
     [7, '2025-10-09', '2025-10-15']);

  r = await reportRange({ grain: 'month', date: '2025-09-10' }, '2025-12-01');
  eq('a past month is compared with the month before, whole', [r.label, r.elapsedDays, r.prior.end, r.prior.label],
     ['September 2025', 30, '2025-08-30', 'the same 30 days of the month before']);

  r = await reportRange({ grain: 'week', date: '2026-01-07' }, '2025-12-01');
  eq('a week not started yet has no days and no comparison', [r.elapsedDays, r.prior, r.buckets.length], [0, null, 0]);

  for (const [q, field] of [[{ preset: 'yesterday' }, 'preset'], [{}, 'grain'], [{ grain: 'week' }, 'date']]) {
    let err = null;
    try { await reportRange(q, '2025-10-15'); } catch (e) { err = e; }
    check(`refused: ${JSON.stringify(q)}`, err && err.field === field, err && err.message);
  }

  console.log('--- the figures ---');
  const pool = new Pool({ connectionString: DB });
  // Week A (6-12 Oct 2025) and week B (13-19 Oct), CDT, so 15:00Z is 10 AM.
  //   A  Mon 6th   14:00-18:00Z (4 h), 40 mi: Uber 9 @10AM (no minutes), Uber 11     -> $20
  //   B  Mon 13th  14:00-19:00Z (5 h), 50 mi: Uber 10+2 tip @10AM 20 min,
  //                                           Uber airport 30 @11AM 40 min,
  //                                           Uber Eats 8 (15 min, no time)          -> $50
  //   B  Wed 15th  14:00-17:00Z (3 h), 30 mi: Uber reservation 12 @10AM 25 min,
  //                                           DoorDash 6                              -> $18
  //   B  a PLACEHOLDER shift on the 14th holding $1,000, which must count nowhere.
  //   Expenses: B Mon Charging 7.50; A Mon Food 5.
  await pool.query(`
    insert into weekly_cash_flow (start_date) values ('2025-10-06'), ('2025-10-13') on conflict do nothing;
    insert into daily_cash_flow (weekly_cash_flow_id, shift_date, clock_in, clock_out, total_shift_miles, is_placeholder)
      select w.id, v.d::date, v.ci::timestamptz, v.co::timestamptz, v.mi, v.ph
        from (values ('2025-10-06', '2025-10-06', '2025-10-06T14:00:00Z', '2025-10-06T18:00:00Z', 40, false),
                     ('2025-10-13', '2025-10-13', '2025-10-13T14:00:00Z', '2025-10-13T19:00:00Z', 50, false),
                     ('2025-10-13', '2025-10-15', '2025-10-15T14:00:00Z', '2025-10-15T17:00:00Z', 30, false),
                     ('2025-10-13', '2025-10-14', null, null, 0, true)) v(wk, d, ci, co, mi, ph)
        join weekly_cash_flow w on w.start_date = v.wk::date;
  `);
  const shiftId = async (d, ph = false) =>
    (await pool.query(`select id from daily_cash_flow where shift_date = $1 and is_placeholder = $2`, [d, ph])).rows[0].id;
  const A = await shiftId('2025-10-06'), B1 = await shiftId('2025-10-13'),
        B2 = await shiftId('2025-10-15'), P = await shiftId('2025-10-14', true);
  const income = (shift, date, source, amount, extra = {}) => pool.query(
    `insert into income_record (daily_cash_flow_id, income_date, source, amount, tips, time_taken_minutes,
                                occurred_at, is_airport, is_reservation)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [shift, date, source, amount, extra.tips ?? null, extra.minutes ?? null, extra.at ?? null,
     !!extra.airport, !!extra.reservation]);
  await income(A, '2025-10-06', 'Uber', 9, { at: '2025-10-06T15:00:00Z' });
  await income(A, '2025-10-06', 'Uber', 11);
  await income(B1, '2025-10-13', 'Uber', 10, { tips: 2, minutes: 20, at: '2025-10-13T15:10:00Z' });
  await income(B1, '2025-10-13', 'Uber', 30, { minutes: 40, at: '2025-10-13T16:30:00Z', airport: true });
  await income(B1, '2025-10-13', 'Uber Eats', 8, { minutes: 15 });
  await income(B2, '2025-10-15', 'Uber', 12, { minutes: 25, at: '2025-10-15T15:00:00Z', reservation: true });
  await income(B2, '2025-10-15', 'Doordash', 6);
  await income(P, '2025-10-14', 'Uber', 1000);
  await pool.query(`insert into expense_record (daily_cash_flow_id, expense_date, amount, type)
                    values ($1, '2025-10-13', 7.50, 'Charging'), ($2, '2025-10-06', 5, 'Food')`, [B1, A]);

  const app = express();
  app.use('/api/records', records);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/records`;
  const GET = async p => { const res = await fetch(base + p); return { status: res.status, body: await res.json() }; };

  const { status, body: rep } = await GET('/report?grain=week&date=2025-10-15');
  eq('answers 200', status, 200);
  eq('period', [rep.period.label, rep.period.start, rep.period.end, rep.period.elapsedDays, rep.period.shifts],
     ['Week of 2025-10-13', '2025-10-13', '2025-10-19', 7, 2]);
  eq('prior: the week before, with its own shift count', [rep.prior.start, rep.prior.end, rep.prior.label, rep.prior.shifts],
     ['2025-10-06', '2025-10-12', 'the week before', 1]);

  const kpi = k => rep.kpis.find(x => x.key === k);
  eq('the six cards, in order', rep.kpis.map(x => x.key),
     ['income', 'expenses', 'net', 'per_shift_hour', 'per_active_hour', 'per_mile']);
  // 50 + 18 = 68; the placeholder's $1,000 is not in it.
  eq('income leaves the placeholder out', kpi('income').value, 68);
  eq('income sub-line counts days', kpi('income').sub, '2 days worked');
  // 68 against 20: +240%.
  eq('income vs the week before', kpi('income').delta, { pct: 240, dir: 'up', good: true });
  // 7.50 against 5.00: +50%, and more spending is not good news.
  eq('more expenses is "up" and not good', kpi('expenses').delta, { pct: 50, dir: 'up', good: false });
  eq('net profit', kpi('net').value, 60.5);
  // 68 over 8 shift hours; 20 over 4 before: 8.50 against 5.00, +70%.
  eq('per shift hour', [kpi('per_shift_hour').value, kpi('per_shift_hour').sub, kpi('per_shift_hour').delta.pct],
     [8.5, '8.00 shift hrs', 70]);
  eq('per mile', [kpi('per_mile').value, kpi('per_mile').sub], [0.85, '80.0 miles']);

  // The new page must agree with the old one, card for card.
  const old = (await GET('/period?grain=week&date=2025-10-15')).body.totals;
  eq('cards match /period exactly',
     rep.kpis.map(x => x.value),
     [old.total_income, old.total_expenses, old.net_profit, old.earnings_per_shift_hour,
      old.earnings_per_active_hour, old.earnings_per_mile]);

  eq('hero is per hour on the clock, with what it was', [rep.hero.value, rep.hero.delta.was, rep.hero.delta.pct], [8.5, 5, 70]);
  // Mon 50/5 = 10; Wed 18/3 = 6; days with no shift have no rate (null, never 0).
  eq('hero line: one rate per day, null on days off', rep.hero.line, [10, null, 6, null, null, null, null]);

  const strip = Object.fromEntries(rep.strip.map(x => [x.key, x.value]));
  // 60.50 / 80 = 0.75625.
  eq('strip', strip, { trips: 5, hours: 8, miles: 80, net_per_mile: 0.76 });

  const ring = Object.fromEntries(rep.rideTypes.rows.map(x => [x.key, [x.trips, x.share, x.earnings]]));
  eq('ride type ring adds up to the trips', ring,
     { regular: [1, 20, 12], airport: [1, 20, 30], reservation: [1, 20, 12], other: [2, 40, 14] });

  // Uber rides with a time: 10 AM holds $12 + $12, 11 AM holds $30. All under 10 rides, so thin.
  eq('hours span the hours driven', rep.byHour.slots.map(s => [s.label, s.earnings, s.trips, s.thin]),
     [['10 AM', 24, 2, true], ['11 AM', 30, 1, true]]);
  eq('peaks; no per-hour peak from thin hours', rep.byHour.peak, { earnings: '11', trips: '10', perHour: null });
  // $54 over 85 trip minutes = 38.12 an hour.
  eq('insight', rep.byHour.insight,
     { avgPerHour: 38.12, best: { label: '11 AM', value: 30 }, next: { label: '10 AM', value: 24 } });
  eq('weekdays: all seven, Uber only', rep.byWeekday.slots.map(s => s.earnings), [42, 0, 12, 0, 0, 0, 0]);

  const trend = k => rep.trends.find(x => x.key === k);
  eq('trend keys', rep.trends.map(x => x.key), ['trips', 'per_trip', 'per_shift_hour', 'tips', 'airport', 'reservations']);
  eq('trips trend: value, vs 2 before, per day', [trend('trips').value, trend('trips').delta.pct, trend('trips').points],
     [5, 150, [3, 0, 2, 0, 0, 0, 0]]);
  // 68 / 5 = 13.60 against 20 / 2 = 10.00.
  eq('per trip', [trend('per_trip').value, trend('per_trip').delta.pct], [13.6, 36]);
  eq('tips (none the week before, so no comparison)', [trend('tips').value, trend('tips').delta], [2, null]);

  // $30 over 40 minutes = $45 an hour; $12 over 25 minutes = $28.80.
  eq('airport summary', [rep.summaries.airport.trips, rep.summaries.airport.perTrip, rep.summaries.airport.perHour], [1, 30, 45]);
  eq('reservation summary', [rep.summaries.reservation.trips, rep.summaries.reservation.perHour], [1, 28.8]);
  eq('expenses', rep.expenses, { total: 7.5, byType: [{ type: 'Charging', amount: 7.5, count: 1 }] });

  eq('no "when to work" from thin hours', rep.whenToWork, null);
  eq('takeaway, written by rule', rep.takeaway,
     'Income up 240% on the week before: $68.00 from 2 shifts, against $20.00 from 1 shift. Your best-earning hour was 11 AM.');

  // Codex builds the view against design/fixtures/report.json, so its shape has to
  // stay the API's shape: the same keys at every level (values are invented).
  // Anything that may be null (a delta, a sentence) matches either way.
  const sameShape = (a, b, at) => {
    if (a === null || b === null || a === undefined || b === undefined) return a !== undefined && b !== undefined ? null : at;
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b)) return at;
      return a.length && b.length ? sameShape(a[0], b[0], at + '[0]') : null;
    }
    if (typeof a === 'object' || typeof b === 'object') {
      if (typeof a !== 'object' || typeof b !== 'object') return at;
      const ka = Object.keys(a).sort().join(), kb = Object.keys(b).sort().join();
      if (ka !== kb) return `${at} keys {${ka}} vs {${kb}}`;
      for (const k of Object.keys(a)) { const bad = sameShape(a[k], b[k], `${at}.${k}`); if (bad) return bad; }
    }
    return null;
  };
  const fixture = require('../design/fixtures/report.json');
  delete fixture._note;
  eq('fixture has the API\'s shape', sameShape(fixture, rep, 'report'), null);

  console.log('--- edges ---');
  const empty = (await GET('/report?grain=week&date=2025-11-03')).body;
  eq('an empty week: zeros where zero is true, null rates, no takeaway',
     [empty.kpis[0].value, empty.kpis[3].value, empty.hero.value, empty.byHour.slots, empty.takeaway],
     [0, null, null, [], null]);
  eq('... and no comparison with a week of nothing', empty.kpis[0].delta, null);

  const all = (await GET('/report?preset=all')).body;
  eq('all time has no comparison', [all.prior, all.kpis[0].delta], [null, null]);
  eq('all time starts at the first real shift', all.period.start, '2025-10-06');

  const live = (await GET('/report?preset=this-week')).body;
  check('this week answers', live.period && live.period.preset === 'this-week' && live.kpis.length === 6,
        JSON.stringify(live).slice(0, 200));

  eq('a bad preset is a 400', (await GET('/report?preset=fortnight')).status, 400);

  // The Report tab draws its kept sections from /period over exactly the days
  // the new part covers, which for a preset is a span, not a day/week/month.
  console.log('--- /period over a span of days ---');
  const span = (await GET('/period?from=2025-10-13&to=2025-10-19')).body;
  const wk = (await GET('/period?grain=week&date=2025-10-15')).body;
  eq('a span equal to a week gives the week\'s figures',
     [span.totals, span.bySource, span.shifts.length, span.expensesByType],
     [wk.totals, wk.bySource, wk.shifts.length, wk.expensesByType]);
  eq('... and says which days it covers', [span.grain, span.label, span.start, span.end],
     ['range', '2025-10-13 to 2025-10-19', '2025-10-13', '2025-10-19']);
  const allSpan = (await GET(`/period?from=${all.period.start}&to=${all.period.end}`)).body.totals;
  eq('all time as a span matches the report\'s cards', all.kpis.map(x => x.value),
     [allSpan.total_income, allSpan.total_expenses, allSpan.net_profit, allSpan.earnings_per_shift_hour,
      allSpan.earnings_per_active_hour, allSpan.earnings_per_mile]);
  eq('a span that ends before it starts is a 400', (await GET('/period?from=2025-10-19&to=2025-10-13')).status, 400);
  eq('half a span is a 400', (await GET('/period?from=2025-10-13')).status, 400);

  server.close();
  await pool.end();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
