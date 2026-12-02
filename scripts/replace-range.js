#!/usr/bin/env node
/**
 * Clear a date range so gig-ledger can fill it again.
 *
 * Patrick moved his driving records to gig-ledger (2026-12-01) and decided that
 * gig-ledger is the truth from 2026-11-01: early November went into both apps,
 * later only into gig-ledger, so Patforce's copy of those weeks has gaps and
 * doubles. This deletes Patforce's income, expense and shift records in the
 * range so gig-ledger's daily sync (scripts/sync-patforce.js in that repo) can
 * send the full set.
 *
 *   node scripts/replace-range.js --from 2026-11-01 --to 2026-12-01            # dry run
 *   node scripts/replace-range.js --from 2026-11-01 --to 2026-12-01 --apply    # after a pg_dump
 *
 * The dry run lists what would go, and above all what only Patforce has in that
 * range (DoorDash dash and active time, total miles, typed notes, kept
 * screenshots), because that is lost unless it is carried across. It prints
 * counts and record numbers, never amounts.
 *
 * Never touched: the bulk import (DCF-0000 / WCF-0000, is_placeholder), weekly
 * rows, and anything gig-ledger already sent (external_id gig-ledger-...).
 * A shift is deleted only once nothing is left on it.
 */

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const SHOT_DIR = process.env.PATFORCE_SHOT_DIR || '/srv/patforce-shots';
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : null; };
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

const from = arg('from'), to = arg('to'), apply = process.argv.includes('--apply');
if (!isDay(from) || !isDay(to) || from > to) {
  console.error('Usage: node scripts/replace-range.js --from YYYY-MM-DD --to YYYY-MM-DD [--apply]');
  process.exit(1);
}
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set.'); process.exit(1); }

const NOT_GL = `coalesce(left(external_id, 11), '') <> 'gig-ledger-'`;

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query('begin');
    const q = async (sql, args = [from, to]) => (await client.query(sql, args)).rows;

    const income = await q(
      `select i.id, i.record_no, i.income_date::text d, i.external_id, i.total_miles, i.notes,
              d.is_placeholder
         from income_record i left join daily_cash_flow d on d.id = i.daily_cash_flow_id
        where i.income_date between $1 and $2 and ${NOT_GL.replace(/external_id/g, 'i.external_id')}
          and not coalesce(d.is_placeholder, false)
        order by i.income_date, i.id`);
    const expenses = await q(
      `select e.id, e.record_no, e.expense_date::text d, e.type_explanation
         from expense_record e left join daily_cash_flow d on d.id = e.daily_cash_flow_id
        where e.expense_date between $1 and $2 and ${NOT_GL.replace(/external_id/g, 'e.external_id')}
          and not coalesce(d.is_placeholder, false)
        order by e.expense_date, e.id`);
    const shifts = await q(
      `select id, record_no, shift_date::text d, clock_in, clock_out, total_shift_miles,
              doordash_dash_time_hours dash, doordash_active_time_hours active
         from daily_cash_flow
        where shift_date between $1 and $2 and not is_placeholder and ${NOT_GL}
        order by shift_date, id`);

    // What only Patforce holds in this range.
    const dash = shifts.filter((s) => Number(s.dash) > 0 || s.active !== null);
    const totalMiles = income.filter((i) => i.total_miles !== null && Number(i.total_miles) > 0);
    const notes = income.filter((i) => i.notes && i.notes.trim());
    const shots = income
      .map((i) => /^pixit-([0-9a-f-]{36})-\d+$/i.exec(i.external_id || ''))
      .filter(Boolean)
      .map((m) => m[1])
      .filter((id, n, all) => all.indexOf(id) === n && fs.existsSync(path.join(SHOT_DIR, `${id}.jpg`)));
    const typedShiftMiles = shifts.filter((s) => Number(s.total_shift_miles) > 0);

    const list = (rows, f = (r) => r.record_no) => rows.map(f).join(', ') || 'none';
    console.log(`${apply ? 'APPLYING' : 'DRY RUN'}: clear Patforce records dated ${from} to ${to}`);
    console.log(`  Income:   ${income.length} to delete`);
    console.log(`  Expenses: ${expenses.length} to delete`);
    console.log(`  Shifts:   ${shifts.length} to delete once empty`);
    console.log('');
    console.log('Only Patforce has these (lost unless carried across):');
    console.log(`  DoorDash dash or active time on ${dash.length} shift(s): ${list(dash, (s) => `${s.record_no} ${s.d}`)}`);
    console.log(`  Typed shift miles on ${typedShiftMiles.length} shift(s) (gig-ledger has its own miles for these days)`);
    console.log(`  Total miles on ${totalMiles.length} income record(s): ${list(totalMiles)}`);
    console.log(`  Notes on ${notes.length} income record(s): ${list(notes)}`);
    console.log(`  Kept screenshots for ${shots.length} record(s) (the files stay in ${SHOT_DIR}; only the link to them goes)`);

    if (!apply) {
      await client.query('rollback');
      console.log('\nNothing was changed. Take a pg_dump first (db/BACKUP.md), then add --apply.');
      return;
    }

    const del = async (table, ids) => (ids.length
      ? (await client.query(`delete from ${table} where id = any($1::bigint[])`, [ids])).rowCount : 0);
    const nIncome = await del('income_record', income.map((r) => r.id));
    const nExpense = await del('expense_record', expenses.map((r) => r.id));
    const empty = (await client.query(
      `select id from daily_cash_flow d
        where d.id = any($1::bigint[])
          and not exists (select 1 from income_record i where i.daily_cash_flow_id = d.id)
          and not exists (select 1 from expense_record e where e.daily_cash_flow_id = d.id)`,
      [shifts.map((s) => s.id)])).rows.map((r) => r.id);
    const nShift = await del('daily_cash_flow', empty);
    await client.query('commit');
    console.log(`\nDeleted ${nIncome} income, ${nExpense} expense and ${nShift} shift record(s).`);
    if (nShift < shifts.length) console.log(`Kept ${shifts.length - nShift} shift(s) that still hold records from outside the range.`);
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
})().catch((e) => { console.error('replace-range:', e.message); process.exit(1); });
