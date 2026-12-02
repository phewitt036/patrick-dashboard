/**
 * Record management — the part Salesforce was doing that no code replaced.
 *
 * routes/income.js keeps the eight read endpoints the dashboard already calls,
 * deliberately still shaped like Salesforce. This is new surface with no legacy
 * consumer, so it uses plain names: `totalEarnings`, not `Total_Earnings__c`.
 *
 * Every total still comes from the views. Nothing here writes a computed value.
 */

const express = require('express');
const path = require('path');
const fsp = require('fs/promises');
const router = express.Router();
const { pool, withTransaction, requireDatabase } = require('../lib/db');

router.use(requireDatabase);

// Written by the screenshot ingest in routes/ingest.js; read here for the browser.
const SHOT_DIR = process.env.PATFORCE_SHOT_DIR || '/srv/patforce-shots';

const TZ = 'America/Chicago';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

const SOURCES = ['Uber', 'Uber Eats', 'Doordash', 'other'];
const EXPENSE_TYPES = ['Food', 'Charging', 'Toll', 'Tires', 'Maintenance', 'Other'];
// Must match income_uber_level_valid in db/013. Patrick's list (2026-11-03);
// "Cancellation Fee" is not a ride level but is how those records are told apart.
const UBER_LEVELS = ['UberX', 'UberX Priority', 'Comfort', 'Comfort Electric', 'Share',
                     'Business Comfort', 'VIP', 'Cancellation Fee'];

// ---------------------------------------------------------------------------
// Input handling
// ---------------------------------------------------------------------------

/**
 * Collects WHERE fragments and their parameters. Every bare `$` in a fragment
 * becomes the same numbered placeholder, so one value can be matched against
 * several columns without hand-counting indexes.
 */
function filters() {
  const where = [];
  const params = [];
  return {
    add(sql, value) {
      params.push(value);
      where.push(sql.replaceAll('$', `$${params.length}`));
    },
    // Alternatives joined by OR, each binding its own value: one search box
    // that can mean a record number, an amount or a date.
    addAny(parts) {
      if (!parts.length) return;
      where.push('(' + parts.map(([sql, value]) => {
        params.push(value);
        return sql.replaceAll('$', `$${params.length}`);
      }).join(' or ') + ')');
    },
    get clause() { return where.length ? `where ${where.join(' and ')}` : ''; },
    get params() { return params; }
  };
}

class BadRequest extends Error {
  constructor(message, field) { super(message); this.field = field; }
}

/** Money and distances: absent stays absent, a blank string is absent too. */
function optionalNumber(value, field, { min = null } = {}) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new BadRequest(`${field} must be a number`, field);
  if (min !== null && n < min) throw new BadRequest(`${field} cannot be less than ${min}`, field);
  return n;
}

function requiredNumber(value, field, opts) {
  const n = optionalNumber(value, field, opts);
  if (n === null) throw new BadRequest(`${field} is required`, field);
  return n;
}

function requiredDate(value, field) {
  if (!value || !ISO_DATE.test(value)) throw new BadRequest(`${field} must be YYYY-MM-DD`, field);
  return value;
}

/**
 * A moment, as read off a screenshot, resolved to an absolute instant.
 *
 * Accepts a full ISO string with an offset, and also a bare local wall-clock
 * "2026-09-10T13:07", which is what a screenshot actually shows. A bare one is
 * read in the SERVER's local timezone, which is the same America/Chicago the
 * rest of this app assumes and the one he was driving in. Anything sent from
 * another machine should carry its offset rather than rely on that.
 */
function optionalMoment(value, field) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).trim().replace(' ', 'T');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.test(s)) {
    throw new BadRequest(`${field} must look like 2026-09-10T13:07 or a full ISO timestamp.`, field);
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new BadRequest(`${field} is not a real date and time.`, field);
  return d.toISOString();
}

/**
 * A yes/no flag. Returns undefined when the caller did not send it at all, so an
 * update that never mentions the flag leaves it as it was rather than clearing it.
 * Strings are accepted because a form and a screenshot reading both produce them.
 */
function optionalFlag(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === '' || value === false || value === 0) return false;
  if (value === true || value === 1) return true;
  const s = String(value).trim().toLowerCase();
  if (['true', 'yes', 'on', '1'].includes(s)) return true;
  if (['false', 'no', 'off', '0'].includes(s)) return false;
  throw new BadRequest(`${field} must be true or false`, field);
}

function optionalText(value, field, max) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).trim();
  if (!s) return null;
  if (s.length > max) throw new BadRequest(`${field} is longer than ${max} characters`, field);
  return s;
}

function oneOf(value, allowed, field, { required = true } = {}) {
  if (value === null || value === undefined || value === '') {
    if (required) throw new BadRequest(`${field} is required`, field);
    return null;
  }
  if (!allowed.includes(value)) {
    throw new BadRequest(`${field} must be one of: ${allowed.join(', ')}`, field);
  }
  return value;
}

const id = v => (/^\d+$/.test(String(v)) ? Number(v) : null);

/** Turn a constraint violation back into the sentence a person can act on. */
function explain(e) {
  const byConstraint = {
    income_source_valid: 'That platform is not one of the allowed values.',
    income_uber_level_requires_uber: 'An Uber level can only go on an Uber or Uber Eats record.',
    income_uber_level_valid: `Uber level must be one of: ${UBER_LEVELS.join(', ')}.`,
    income_uber_points_valid: 'Uber points cannot be negative.',
    income_uber_points_requires_uber: 'Uber points can only go on an Uber or Uber Eats record.',
    income_miles_not_negative: 'Miles cannot be negative.',
    income_time_not_negative: 'Time cannot be negative.',
    expense_type_valid: 'That expense type is not one of the allowed values.',
    expense_amount_not_negative: 'An expense cannot be negative.',
    dcf_clock_out_after_in: 'Clock-out cannot be before clock-in.',
    dcf_clock_out_needs_in: 'A shift cannot have a clock-out without a clock-in.',
    dcf_miles_not_negative: 'Shift miles cannot be negative.',
    daily_cash_flow_one_open_shift: 'Another shift is already open. Close it first.',
    weekly_starts_monday: 'Weeks run Monday to Sunday.'
  };
  return byConstraint[e.constraint] || null;
}

function handle(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof BadRequest) return res.status(400).json({ error: e.message, field: e.field });
      const friendly = explain(e);
      if (friendly) return res.status(400).json({ error: friendly, constraint: e.constraint });
      console.error('[records]', e);
      res.status(500).json({ error: e.message });
    }
  };
}

// ---------------------------------------------------------------------------
// Shift linking
// ---------------------------------------------------------------------------

/**
 * Which shift does a record on this date belong to?
 *
 * Salesforce reused only an *open* shift and minted a new one otherwise, so
 * backfilling a day that was already clocked out always created a second shift
 * and the history is full of them. Here: one shift on that date wins outright,
 * several resolve to the open one or the latest, and none leaves the record
 * unlinked rather than inventing a shift that never happened.
 */
async function shiftForDate(client, date) {
  const { rows } = await client.query(
    `select id from daily_cash_flow
      where shift_date = $1 and not is_placeholder
      order by (clock_out is null) desc, clock_in desc nulls last
      limit 1`,
    [date]
  );
  return rows[0]?.id ?? null;
}

/** Weeks are created on demand so a backfilled shift always has a parent. */
/**
 * The shift for a date, opening one if there is none.
 *
 * Until now a record landing on a day with no shift stayed unlinked, on the
 * principle that inventing a shift produces the empty records the Salesforce
 * history is full of. That principle held when shifts were typed by hand. It
 * stopped holding once Pixit became the way records arrive: the first delivery
 * of a day would land with nowhere to go, and its hours, miles and rates would
 * belong to nothing.
 *
 * Two rules keep it honest.
 *
 * A clock-in is only invented for TODAY, where "now" is a true statement about
 * when the shift started. For any other date the shift is created with no times
 * at all rather than a fabricated one - it exists, the record links to it, the
 * week rolls it up, and nothing claims to know hours nobody recorded. That is
 * the same shape the imported history already uses.
 *
 * The schema permits exactly one open shift, so opening today's means closing
 * anything left open on an earlier day. It is closed at its own last income
 * record, or at its clock-in if it has none - the same repair the installer
 * applies to abandoned shifts, and the caller is told it happened.
 */
/**
 * The shift whose clocked window contains a moment. This is the whole point of
 * recording when a delivery happened: a screenshot uploaded at 11pm for a
 * delivery made at 9:15am belongs to the 9am shift, and no rule based on when
 * the upload arrived can know that. Measured on the real data, a new shift has
 * begun 4 minutes after a clock-out and a straggler has landed 625 minutes
 * after one, so the two are indistinguishable by upload time alone.
 *
 * An open shift counts as running up to now, so a delivery on the shift he is
 * currently driving matches it.
 */
async function shiftContaining(client, moment) {
  const { rows } = await client.query(
    `select id from daily_cash_flow
      where not is_placeholder
        and clock_in is not null
        and clock_in <= $1::timestamptz
        and coalesce(clock_out, now()) >= $1::timestamptz
      order by clock_in desc
      limit 1`, [moment]);
  return rows[0]?.id ?? null;
}

async function shiftForDateOrOpen(client, date, occurredAt) {
  // A real delivery time beats every other rule here, including the open shift.
  if (occurredAt) {
    const containing = await shiftContaining(client, occurredAt);
    if (containing) {
      return { id: containing, createdShift: false, closedAbandoned: null, matchedByTime: true };
    }
  }

  const { rows: [today] } = await client.query(
    `select (now() at time zone $1)::date = $2::date as is_today`, [TZ, date]);
  const isToday = today.is_today;

  // What is running right now, and whether it belongs to this record's day.
  const { rows: openRows } = await client.query(
    `select id, record_no, shift_date = $1::date as same_day,
            coalesce(left(external_id, 11) = 'gig-ledger-', false) as from_gig_ledger
       from daily_cash_flow
      where clock_in is not null and clock_out is null and not is_placeholder
      limit 1`, [date]);
  const open = openRows[0] || null;

  // A shift that is clocked in takes the record, always. This is the ordinary
  // case: the first delivery of a shift opens it and every one after joins it.
  if (open && open.same_day) {
    return { id: open.id, createdShift: false, closedAbandoned: null };
  }

  // Not today, so there is no "now" to clock in. Join a shift already on that
  // date if there is one, otherwise make an untimed one: the record needs
  // somewhere to live and the week needs to roll it up, but inventing a
  // clock-in for a day that has already happened would be a lie.
  if (!isToday) {
    const existing = await shiftForDate(client, date);
    if (existing) return { id: existing, createdShift: false, closedAbandoned: null };
    const weekId = await weekForDate(client, date);
    const { rows } = await client.query(
      `insert into daily_cash_flow (weekly_cash_flow_id, shift_date)
       values ($1, $2) returning id`, [weekId, date]);
    return { id: rows[0].id, createdShift: true, openedNow: false, closedAbandoned: null };
  }

  // Today, with nothing clocked in, and the day already holds a finished shift.
  //
  // This used to open a second shift. The reason was sound: two shifts in a day
  // is normal, and silently folding an afternoon's income into the morning's
  // closed record credits those earnings to hours they were not earned in, which
  // flatters that shift's rate. The cost was that a straggler screenshot uploaded
  // after clocking out opened an empty shift instead of joining the one it came
  // from - which is what happened on 2026-09-17 and had to be deleted by hand.
  //
  // Changed at Patrick's request (2026-09-17) to join the finished shift. The old
  // objection was really to doing it *silently*, so this says so: `joinedClosed`
  // travels back through the ingest's shiftNotes to whatever pushed the record.
  // A delivery whose real time is known never reaches here - shiftContaining above
  // has already placed it - so this only decides the genuinely ambiguous case,
  // where nothing on the screenshot says when the delivery happened.
  const { rows: finished } = await client.query(
    `select id, record_no from daily_cash_flow
      where shift_date = $1::date and not is_placeholder
        and clock_in is not null and clock_out is not null
      order by clock_out desc
      limit 1`, [date]);
  if (finished[0]) {
    return {
      id: finished[0].id, createdShift: false, closedAbandoned: null,
      joinedClosed: finished[0].record_no
    };
  }

  // The open shift came from gig-ledger (2026-12-01), whose clock times are the
  // truth: closing it here would zero its hours and the next sync would be
  // refused trying to reopen it. So it stays open, and this record gets an
  // untimed shift for today instead - no clock-in, so it doesn't compete for the
  // one open slot. Every other case below is unchanged.
  if (open && open.from_gig_ledger) {
    const weekId = await weekForDate(client, date);
    const { rows } = await client.query(
      `insert into daily_cash_flow (weekly_cash_flow_id, shift_date)
       values ($1, $2) returning id`, [weekId, date]);
    return { id: rows[0].id, createdShift: true, openedNow: false, closedAbandoned: null };
  }

  let closedAbandoned = null;
  if (open) {
    // Something is open from another day. Closed at its own clock-in, so it
    // records zero hours rather than a fabricated duration: the obvious
    // alternative, its last income record, is a row insert time rather than
    // when the delivery happened, and produced a 37-hour shift in testing.
    const { rows: closed } = await client.query(
      `update daily_cash_flow
          set clock_out = clock_in
        where id = $1
        returning record_no, clock_out`, [open.id]);
    closedAbandoned = closed[0] || null;
  }

  const weekId = await weekForDate(client, date);
  // Clocked in at the delivery when we know it. Opening at "now" put today's
  // 12:40 shift on the board at 14:46, because that is when its first record
  // happened to be pushed.
  const { rows } = await client.query(
    `insert into daily_cash_flow (weekly_cash_flow_id, shift_date, clock_in)
     values ($1, $2, coalesce($3::timestamptz, now())) returning id`,
    [weekId, date, occurredAt || null]);

  return {
    id: rows[0].id, createdShift: true, openedNow: true,
    openedAt: occurredAt || null, closedAbandoned
  };
}

/**
 * The shift an expense belongs to.
 *
 * An expense is bought during a shift, not on a date: the coffee at 11pm and the
 * charge at 1am belong to the shift that is running, whatever the calendar says.
 * So the open shift wins outright when there is one.
 *
 * With nothing open it falls to the most recently clocked-out shift, which is
 * the one just finished. That search is capped at the expense's own date so a
 * backdated receipt cannot attach itself to a shift worked afterwards - "most
 * recent" has to mean most recent as of the expense, not as of now.
 *
 * Unlike income this never creates a shift. Buying something is not evidence
 * that a shift was worked, and a shift invented from a receipt would carry
 * expenses against no earnings at all.
 */
async function shiftForExpense(client, date) {
  const { rows: open } = await client.query(
    `select id from daily_cash_flow
      where clock_in is not null and clock_out is null and not is_placeholder
      limit 1`);
  if (open.length) return open[0].id;

  const { rows } = await client.query(
    `select id from daily_cash_flow
      where not is_placeholder and shift_date <= $1
      order by clock_out desc nulls last, shift_date desc, id desc
      limit 1`, [date]);
  return rows[0]?.id ?? null;
}

async function weekForDate(client, date) {
  const { rows } = await client.query(
    `insert into weekly_cash_flow (start_date)
     values (date_trunc('week', $1::date)::date)
     on conflict (start_date) do update set start_date = excluded.start_date
     returning id`,
    [date]
  );
  return rows[0].id;
}

// ---------------------------------------------------------------------------
// Income
// ---------------------------------------------------------------------------

const INCOME_SORTS = {
  date: 'income_date', amount: 'total_earnings', source: 'source',
  store: 'store', miles: 'miles_driven', record: 'record_no'
};

const RIDE_TYPES = ['regular', 'airport', 'reservation'];
const BONUS = ['with', 'none'];
// The level filter's choice for the records that never had one written down.
const NO_LEVEL = '(none)';

/**
 * What a search box means, as alternatives any one of which can match. One
 * reading for every record list, and for the header's find-anything box.
 *
 * He searches to find one record without paging through forty pages, so a
 * number is read as the things a number can be - a record (1913, INC-1913), an
 * exact amount on any of the list's money fields, or (three digits and up) part
 * of a store's address - rather than as text over the record numbers too, where
 * "150" would also match every INC-x150. Another type's number finds what it
 * belongs to or holds: DCF-0119 on Income is that shift's records, INC-1913 on
 * Shifts is the shift it was earned on. A date (2026-09-25, 9/25/2026, or 9/25
 * in any year) finds that day's. Anything else is text over the list's own
 * text columns.
 *
 * `related: false` is the find box, which wants each record by its own number
 * only, so that DCF-0119 lands on the shift rather than on its ten deliveries.
 */
const RECORD_PREFIXES = ['INC', 'EXP', 'DCF', 'WCF'];

function searchParts(raw, t, { related = true } = {}) {
  const q = String(raw).trim().slice(0, 100);
  if (!q) return [];
  const parts = [];

  const rec = q.match(/^([a-z]{3})?[\s#-]*(\d{1,6})$/i);
  const prefix = rec && (rec[1] || t.prefix).toUpperCase();
  if (rec && RECORD_PREFIXES.includes(prefix)) {
    const no = `${prefix}-${rec[2].replace(/^0+(?=\d)/, '').padStart(4, '0')}`;
    if (prefix === t.prefix) parts.push([`${t.record} = $`, no]);
    else if (related && t.related && t.related[prefix]) parts.push([t.related[prefix], no]);
    // A record number typed with its prefix is never also read as text: on the
    // find box, DCF-0119 would otherwise match every record that mentions it.
    if (rec[1]) return parts.length ? parts : [['$::boolean', false]];
  }

  const amount = q.match(/^\$?\s*(\d{1,6}(?:\.\d{1,2})?)$/);
  if (amount && t.amounts) parts.push([`$::numeric in (${t.amounts.join(', ')})`, amount[1]]);

  // Three or more digits can also be part of an address (6020 Long Prairie Rd);
  // shorter ones would match half the stores in the table.
  if (t.address && /^\d{3,}$/.test(q)) {
    parts.push([`(${t.address.map(c => `${c} ilike $`).join(' or ')})`, `%${q}%`]);
  }

  const iso = q.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const us = q.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
  const ymd = iso ? [iso[1], iso[2], iso[3]]
            : us && us[3] ? [us[3].length === 2 ? '20' + us[3] : us[3], us[1], us[2]]
            : null;
  const pad = n => String(n).padStart(2, '0');
  if (ymd) {
    const [y, m, d] = ymd.map(Number);
    const day = new Date(Date.UTC(y, m - 1, d));
    if (day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d) {
      parts.push([t.onDate, `${y}-${pad(m)}-${pad(d)}`]);
    }
  } else if (us && Number(us[1]) >= 1 && Number(us[1]) <= 12 && Number(us[2]) >= 1 && Number(us[2]) <= 31) {
    parts.push([t.onMonthDay, `${pad(us[1])}-${pad(us[2])}`]);
  }

  if (!parts.length) {
    // Text. % and _ typed into the box are literal, not wildcards.
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    parts.push([`(${t.text.map(c => `${c} ilike $`).join(' or ')})`, like]);
    if (related) for (const sub of t.textRelated || []) parts.push([sub, like]);
  }
  return parts;
}

const inShift = (col, where = 'record_no = $') => `${col} in (select id from daily_cash_flow where ${where})`;
const inWeek = col => inShift(col, 'weekly_cash_flow_id in (select id from weekly_cash_flow where record_no = $)');

/**
 * Each list's searchable columns. Income uses only income_record columns,
 * because the bulk tick runs the same filter against the bare table.
 */
const SEARCH = {
  income: {
    prefix: 'INC', record: 'r.record_no',
    amounts: ['r.total_earnings', 'r.amount', 'r.tips', 'r.surge_bonus'],
    address: ['r.store', 'r.notes'],
    onDate: 'r.income_date = $::date',
    onMonthDay: `to_char(r.income_date, 'MM-DD') = $`,
    text: ['r.store', 'r.source', 'r.uber_level', 'r.notes', 'r.record_no'],
    textRelated: [inShift('r.daily_cash_flow_id', 'record_no ilike $')],
    related: { DCF: inShift('r.daily_cash_flow_id'), WCF: inWeek('r.daily_cash_flow_id') }
  },
  expense: {
    prefix: 'EXP', record: 'e.record_no',
    amounts: ['e.amount'],
    address: ['e.store', 'e.store_street', 'e.type_explanation'],
    onDate: 'e.expense_date = $::date',
    onMonthDay: `to_char(e.expense_date, 'MM-DD') = $`,
    text: ['e.store', 'e.type', 'e.type_explanation', 'e.store_street', 'e.store_city', 'e.record_no'],
    textRelated: [inShift('e.daily_cash_flow_id', 'record_no ilike $')],
    related: { DCF: inShift('e.daily_cash_flow_id'), WCF: inWeek('e.daily_cash_flow_id') }
  },
  shift: {
    prefix: 'DCF', record: 'v.record_no',
    amounts: ['round(v.total_income, 2)', 'round(v.total_expenses, 2)', 'round(v.net_profit, 2)'],
    onDate: 'v.shift_date = $::date',
    onMonthDay: `to_char(v.shift_date, 'MM-DD') = $`,
    text: ['v.record_no', 'v.day_of_week'],
    // "Chipotle" on Shifts: the shifts he delivered it on.
    textRelated: ['v.id in (select daily_cash_flow_id from income_record where store ilike $ or notes ilike $)'],
    related: {
      INC: 'v.id in (select daily_cash_flow_id from income_record where record_no = $)',
      EXP: 'v.id in (select daily_cash_flow_id from expense_record where record_no = $)',
      WCF: 'v.weekly_cash_flow_id in (select id from weekly_cash_flow where record_no = $)'
    }
  },
  week: {
    prefix: 'WCF', record: 'w.record_no',
    amounts: ['round(w.weekly_total_income, 2)', 'round(w.weekly_total_expenses, 2)', 'round(w.net_profit, 2)'],
    onDate: '$::date between w.start_date and w.end_date',
    onMonthDay: `exists (select 1 from generate_series(w.start_date, w.end_date, interval '1 day') g
                          where to_char(g, 'MM-DD') = $)`,
    text: ['w.record_no'],
    related: {
      DCF: 'w.id in (select weekly_cash_flow_id from daily_cash_flow where record_no = $)',
      INC: `w.id in (select d.weekly_cash_flow_id from income_record i
                       join daily_cash_flow d on d.id = i.daily_cash_flow_id where i.record_no = $)`,
      EXP: `w.id in (select d.weekly_cash_flow_id from expense_record x
                       join daily_cash_flow d on d.id = x.daily_cash_flow_id where x.record_no = $)`
    }
  }
};

/**
 * The income list's filters, shared by the list and by the bulk tick below so the
 * two can never disagree about which records "these" are.
 *
 * ride and bonus exist so Patrick can answer his own questions from the phone:
 * reservation rides carry no surge bonus, so "Uber, no bonus, since the 28th" is
 * the list of likely reservations to look over and tick.
 */
function incomeFilter(query) {
  const { from, to, source, q, ride, bonus, level } = query;
  const f = filters();
  if (from) f.add('r.income_date >= $', requiredDate(from, 'from'));
  if (to) f.add('r.income_date <= $', requiredDate(to, 'to'));
  if (source) f.add('r.source = $', oneOf(source, SOURCES, 'source'));
  if (q) f.addAny(searchParts(q, SEARCH.income));
  // Compared with a bound true rather than written bare, because add() always binds.
  if (ride) {
    const kind = oneOf(ride, RIDE_TYPES, 'ride');
    f.add(kind === 'airport' ? 'r.is_airport = $'
        : kind === 'reservation' ? 'r.is_reservation = $'
        : '(not r.is_airport and not r.is_reservation) = $', true);
  }
  // Uber level (UberX, Comfort...) is its own filter beside ride type: one is the
  // product he was sent, the other how the trip was booked or where it went.
  // Matched as stored rather than against a list, since the list is whatever
  // Uber has called its products on his screenshots.
  if (level) {
    if (level === NO_LEVEL) f.add(`coalesce(r.uber_level, '') = $`, '');
    else f.add('r.uber_level = $', String(level).slice(0, 60));
  }
  if (bonus) f.add('(coalesce(r.surge_bonus, 0) > 0) = $', oneOf(bonus, BONUS, 'bonus') === 'with');
  return f;
}

router.get('/income', handle(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const sort = INCOME_SORTS[req.query.sort] || 'income_date';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';

  const { clause, params } = incomeFilter(req.query);

  const [rows, count] = await Promise.all([
    pool.query(
      `select r.*, d.record_no as shift_record_no, d.shift_date
         from v_income_record r
         left join daily_cash_flow d on d.id = r.daily_cash_flow_id
         ${clause}
        order by ${sort} ${dir} nulls last, r.id ${dir}
        limit ${limit} offset ${offset}`,
      params
    ),
    // The WCF-0000 bulk import is six months of history dropped in as one
    // placeholder shift. It is excluded from every rate and every period figure
    // in the app, so the earnings total on this list disagreed with the
    // dashboard by $41,359 and nothing on screen said why. Measured under the
    // same filter, so narrowing to a real date range simply zeroes it.
    pool.query(`select count(*)::int as n,
                       coalesce(sum(r.total_earnings), 0) as total,
                       count(*) filter (where d.is_placeholder)::int as bulk_n,
                       coalesce(sum(r.total_earnings) filter (where d.is_placeholder), 0) as bulk_total,
                       -- Averages for whatever the filters select, so any filter is a
                       -- report. Bulk import out, as everywhere else; each rate over
                       -- only the records that carry its denominator.
                       count(*) filter (where not coalesce(d.is_placeholder, false))::int as real_n,
                       coalesce(sum(r.total_earnings) filter (where not coalesce(d.is_placeholder, false)), 0) as real_total,
                       coalesce(sum(r.total_earnings) filter (where not coalesce(d.is_placeholder, false) and r.time_taken_minutes > 0), 0) as timed_total,
                       coalesce(sum(r.time_taken_minutes) filter (where not coalesce(d.is_placeholder, false) and r.time_taken_minutes > 0), 0) as minutes,
                       coalesce(sum(r.total_earnings) filter (where not coalesce(d.is_placeholder, false) and r.miles_driven > 0), 0) as mileaged_total,
                       coalesce(sum(r.miles_driven) filter (where not coalesce(d.is_placeholder, false) and r.miles_driven > 0), 0) as miles
                  from v_income_record r
                  left join daily_cash_flow d on d.id = r.daily_cash_flow_id
                  ${clause}`, params)
  ]);

  const c = count.rows[0];
  const rate = (num, den) => (Number(den) > 0 ? Number((Number(num) / Number(den)).toFixed(2)) : null);
  res.json({
    records: rows.rows,
    total: c.n,
    sumEarnings: c.total,
    bulkImport: { count: c.bulk_n, earnings: c.bulk_total },
    averages: {
      records: c.real_n,
      perRecord: rate(c.real_total, c.real_n),
      perHour: rate(c.timed_total, Number(c.minutes) / 60),
      perMile: rate(c.mileaged_total, c.miles)
    },
    limit, offset
  });
}));

/**
 * Tick or clear a ride-type flag on every record the list's filters select.
 *
 * Takes the filters rather than a list of ids so it reaches past the 50 on screen,
 * and `expect` - the count the page showed - so it refuses if anything changed in
 * between: the records ticked are exactly the ones he looked at, or none are.
 * Uber rides only, whatever the filter says; a delivery is never either.
 */
router.post('/income/bulk-flags', handle(async (req, res) => {
  const body = req.body || {};
  const sets = [];
  for (const [col, key] of [['is_airport', 'isAirport'], ['is_reservation', 'isReservation']]) {
    const v = optionalFlag(body[key], key);
    if (v !== undefined) sets.push([col, v]);
  }
  if (!sets.length) throw new BadRequest('Send isAirport and/or isReservation.');
  const expect = Number(body.expect);
  if (!Number.isInteger(expect) || expect < 1) throw new BadRequest('expect must be the number of records shown.', 'expect');
  if (expect > 500) throw new BadRequest('At most 500 records at once. Narrow the filters.', 'expect');

  const f = incomeFilter(body.filter || {});
  f.add("r.source = $", 'Uber');
  const { clause, params } = f;

  const out = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `select r.id from income_record r ${clause} for update`, params);
    if (rows.length !== expect) return { mismatch: rows.length };
    const ids = rows.map(r => r.id);
    const vals = sets.map(s => s[1]);
    await client.query(
      `update income_record set ${sets.map(([col], i) => `${col} = $${i + 2}`).join(', ')}
        where id = any($1::bigint[])`, [ids, ...vals]);
    return { updated: ids.length };
  });

  if (out.mismatch !== undefined) {
    return res.status(409).json({
      error: `The filters now match ${out.mismatch} Uber rides, not the ${expect} shown. Reload and try again.`
    });
  }
  res.json(out);
}));

function incomeFields(body) {
  const source = oneOf(body.source, SOURCES, 'source');
  const uberLevel = oneOf(optionalText(body.uberLevel, 'uberLevel', 255), UBER_LEVELS, 'uberLevel', { required: false });
  if (uberLevel && !['Uber', 'Uber Eats'].includes(source)) {
    throw new BadRequest('An Uber level only applies to Uber or Uber Eats.', 'uberLevel');
  }
  const uberPoints = optionalNumber(body.uberPoints, 'uberPoints', { min: 0 });
  if (uberPoints !== null && !Number.isInteger(uberPoints)) {
    throw new BadRequest('Uber points must be a whole number.', 'uberPoints');
  }
  if (uberPoints !== null && !['Uber', 'Uber Eats'].includes(source)) {
    throw new BadRequest('Uber points only apply to Uber or Uber Eats.', 'uberPoints');
  }
  const fields = {
    income_date: requiredDate(body.incomeDate, 'incomeDate'),
    source,
    store: optionalText(body.store, 'store', 255),
    // Zero is a real value: a cancellation can pay nothing but still tip.
    amount: requiredNumber(body.amount, 'amount', { min: 0 }),
    tips: optionalNumber(body.tips, 'tips', { min: 0 }),
    surge_bonus: optionalNumber(body.surgeBonus, 'surgeBonus', { min: 0 }),
    uber_level: uberLevel,
    uber_points: uberPoints,
    miles_driven: optionalNumber(body.milesDriven, 'milesDriven', { min: 0 }),
    total_miles: optionalNumber(body.totalMiles, 'totalMiles', { min: 0 }),
    // Minutes, as the column name says. The UI collects minutes too.
    time_taken_minutes: optionalNumber(body.timeTakenMinutes, 'timeTakenMinutes', { min: 0 }),
    notes: optionalText(body.notes, 'notes', 4000),
    // When the delivery happened, if the screenshot showed it. Distinct from
    // created_at, which is only when the row was written.
    occurred_at: optionalMoment(body.occurredAt, 'occurredAt'),
    is_airport: optionalFlag(body.isAirport, 'isAirport'),
    is_reservation: optionalFlag(body.isReservation, 'isReservation')
  };
  // A field the caller never sent is left out, so the insert takes the column
  // default and an update leaves the stored value alone. occurred_at is in this
  // list because the edit form has no box for it: before, saving any edit there
  // quietly erased the delivery time Pixit had read off the screenshot.
  // uber_points too: a Pixit correction from a screenshot read before points were
  // asked for would otherwise erase points typed in by hand.
  for (const [key, sent] of [['occurred_at', body.occurredAt], ['is_airport', body.isAirport],
                             ['is_reservation', body.isReservation], ['uber_points', body.uberPoints]]) {
    if (sent === undefined) delete fields[key];
  }
  // ...unless the record is no longer an Uber one. Pixit strips points from a
  // DoorDash row, so a correction from Uber to DoorDash never sends them, and
  // keeping the stored points would trip income_uber_points_requires_uber.
  if (!['Uber', 'Uber Eats'].includes(source)) fields.uber_points = null;
  return fields;
}

router.post('/income', handle(async (req, res) => {
  const f = incomeFields(req.body || {});
  const record = await withTransaction(async (client) => {
    // An explicit dailyCashFlowId still wins, including an explicit null for
    // anyone who deliberately wants a loose record.
    const link = req.body.dailyCashFlowId !== undefined
      ? { id: id(req.body.dailyCashFlowId), createdShift: false, closedAbandoned: null }
      : await shiftForDateOrOpen(client, f.income_date, f.occurred_at);
    const shiftId = link.id;
    const cols = Object.keys(f).concat('daily_cash_flow_id');
    const vals = Object.values(f).concat(shiftId);
    const { rows } = await client.query(
      `insert into income_record (${cols.join(', ')})
       values (${cols.map((_, i) => `$${i + 1}`).join(', ')})
       returning id`,
      vals
    );
    return { id: rows[0].id, link };
  });
  const { rows } = await pool.query('select * from v_income_record where id = $1', [record.id]);
  res.status(201).json({ ...rows[0], shift: record.link });
}));

router.patch('/income/:id', handle(async (req, res) => {
  const rid = id(req.params.id);
  if (!rid) throw new BadRequest('Invalid id');
  const f = incomeFields(req.body || {});
  if (req.body.dailyCashFlowId !== undefined) f.daily_cash_flow_id = id(req.body.dailyCashFlowId);

  const cols = Object.keys(f);
  const { rows } = await pool.query(
    `update income_record set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}
      where id = $1 returning id`,
    [rid, ...Object.values(f)]
  );
  if (!rows.length) return res.status(404).json({ error: 'No income record with that id' });
  const out = await pool.query('select * from v_income_record where id = $1', [rid]);
  res.json(out.rows[0]);
}));

/**
 * Only the two ride-type flags. The record detail ticks these one at a time from a
 * phone, and the full PATCH above wants every required field sent back with them.
 */
router.patch('/income/:id/flags', handle(async (req, res) => {
  const rid = id(req.params.id);
  if (!rid) throw new BadRequest('Invalid id');
  const body = req.body || {};
  const sets = [], vals = [rid];
  for (const [col, key] of [['is_airport', 'isAirport'], ['is_reservation', 'isReservation']]) {
    const v = optionalFlag(body[key], key);
    if (v !== undefined) { vals.push(v); sets.push(`${col} = $${vals.length}`); }
  }
  if (!sets.length) throw new BadRequest('Send isAirport and/or isReservation.');
  const { rows } = await pool.query(
    `update income_record set ${sets.join(', ')} where id = $1
     returning id, record_no, is_airport, is_reservation`, vals);
  if (!rows.length) return res.status(404).json({ error: 'No income record with that id' });
  res.json(rows[0]);
}));

router.delete('/income/:id', handle(async (req, res) => {
  const rid = id(req.params.id);
  if (!rid) throw new BadRequest('Invalid id');
  const { rows } = await pool.query(
    'delete from income_record where id = $1 returning record_no, total_earnings', [rid]);
  if (!rows.length) return res.status(404).json({ error: 'No income record with that id' });
  res.json({ deleted: rows[0].record_no, amount: rows[0].total_earnings });
}));

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

router.get('/expenses', handle(async (req, res) => {
  const { from, to, type, q } = req.query;
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  const f = filters();
  if (from) f.add('e.expense_date >= $', requiredDate(from, 'from'));
  if (to) f.add('e.expense_date <= $', requiredDate(to, 'to'));
  if (type) f.add('e.type = $', oneOf(type, EXPENSE_TYPES, 'type'));
  if (q) f.addAny(searchParts(q, SEARCH.expense));
  const { clause, params } = f;

  const [rows, count] = await Promise.all([
    pool.query(
      `select e.*, d.record_no as shift_record_no
         from expense_record e
         left join daily_cash_flow d on d.id = e.daily_cash_flow_id
         ${clause}
        order by e.expense_date desc, e.id desc
        limit ${limit} offset ${offset}`, params),
    pool.query(`select count(*)::int as n, coalesce(sum(amount),0) as total
                  from expense_record e ${clause}`, params)
  ]);

  res.json({ records: rows.rows, total: count.rows[0].n, sumAmount: count.rows[0].total, limit, offset });
}));

function expenseFields(body) {
  return {
    expense_date: requiredDate(body.expenseDate, 'expenseDate'),
    amount: requiredNumber(body.amount, 'amount', { min: 0 }),
    type: oneOf(body.type, EXPENSE_TYPES, 'type', { required: false }),
    type_explanation: optionalText(body.typeExplanation, 'typeExplanation', 4000),
    store: optionalText(body.store, 'store', 255)
  };
}

router.post('/expenses', handle(async (req, res) => {
  const f = expenseFields(req.body || {});
  const rid = await withTransaction(async (client) => {
    const shiftId = req.body.dailyCashFlowId !== undefined
      ? id(req.body.dailyCashFlowId)
      : await shiftForExpense(client, f.expense_date);
    const cols = Object.keys(f).concat('daily_cash_flow_id');
    const { rows } = await client.query(
      `insert into expense_record (${cols.join(', ')})
       values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      Object.values(f).concat(shiftId)
    );
    return rows[0].id;
  });
  const { rows } = await pool.query('select * from expense_record where id = $1', [rid]);
  res.status(201).json(rows[0]);
}));

router.patch('/expenses/:id', handle(async (req, res) => {
  const rid = id(req.params.id);
  if (!rid) throw new BadRequest('Invalid id');
  const f = expenseFields(req.body || {});
  if (req.body.dailyCashFlowId !== undefined) f.daily_cash_flow_id = id(req.body.dailyCashFlowId);
  const cols = Object.keys(f);
  const { rows } = await pool.query(
    `update expense_record set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}
      where id = $1 returning id`,
    [rid, ...Object.values(f)]);
  if (!rows.length) return res.status(404).json({ error: 'No expense with that id' });
  const out = await pool.query('select * from expense_record where id = $1', [rid]);
  res.json(out.rows[0]);
}));

router.delete('/expenses/:id', handle(async (req, res) => {
  const rid = id(req.params.id);
  if (!rid) throw new BadRequest('Invalid id');
  const { rows } = await pool.query('delete from expense_record where id = $1 returning record_no, amount', [rid]);
  if (!rows.length) return res.status(404).json({ error: 'No expense with that id' });
  res.json({ deleted: rows[0].record_no, amount: rows[0].amount });
}));

// ---------------------------------------------------------------------------
// Shifts — correcting and backfilling
// ---------------------------------------------------------------------------

router.get('/shifts', handle(async (req, res) => {
  const { from, to, q } = req.query;
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const f = filters();
  if (from) f.add('shift_date >= $', requiredDate(from, 'from'));
  if (to) f.add('shift_date <= $', requiredDate(to, 'to'));
  // Earned money, closed, and no recorded hours: a forgotten clock-out.
  // Deliberately not is_open - every one of these reads false, because a clock_out
  // exists and equals the clock_in, which is why nothing has ever surfaced them.
  if (req.query.needsClockOut === '1') {
    f.add('(not is_open and clock_out is not null and shift_hours = 0 and total_income > $)', 0);
  }
  if (q) f.addAny(searchParts(q, SEARCH.shift));
  const { clause, params } = f;

  const { rows } = await pool.query(
    `select v.*,
            (select count(*)::int from income_record i where i.daily_cash_flow_id = v.id) as income_count,
            (select count(*)::int from expense_record e where e.daily_cash_flow_id = v.id) as expense_count
       from v_daily_cash_flow v ${clause}
      order by shift_date desc, clock_in desc nulls last
      limit ${limit}`, params);
  res.json({ shifts: rows });
}));

function shiftTimes(body) {
  const check = (v, field) => {
    if (v === null || v === undefined || v === '') return null;
    if (!ISO_DATETIME.test(v)) throw new BadRequest(`${field} must be an ISO date-time`, field);
    return v;
  };
  const clockIn = check(body.clockIn, 'clockIn');
  const clockOut = check(body.clockOut, 'clockOut');
  if (clockOut && !clockIn) throw new BadRequest('A clock-out needs a clock-in.', 'clockIn');
  if (clockIn && clockOut && new Date(clockOut) < new Date(clockIn)) {
    throw new BadRequest('Clock-out cannot be before clock-in.', 'clockOut');
  }
  return { clock_in: clockIn, clock_out: clockOut };
}

/** Backfill a shift that was never clocked, then adopt that day's loose records. */
router.post('/shifts', handle(async (req, res) => {
  const body = req.body || {};
  const shiftDate = requiredDate(body.shiftDate, 'shiftDate');
  const times = shiftTimes(body);
  const miles = optionalNumber(body.totalShiftMiles, 'totalShiftMiles', { min: 0 }) ?? 0;
  const dash = optionalNumber(body.doordashDashTimeHours, 'doordashDashTimeHours', { min: 0 }) ?? 0;
  const adopt = body.adoptOrphans !== false;

  const result = await withTransaction(async (client) => {
    const weekId = await weekForDate(client, shiftDate);
    const { rows } = await client.query(
      `insert into daily_cash_flow
         (weekly_cash_flow_id, shift_date, clock_in, clock_out, total_shift_miles, doordash_dash_time_hours)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [weekId, shiftDate, times.clock_in, times.clock_out, miles, dash]);
    const shiftId = rows[0].id;

    let adopted = { income: 0, expenses: 0 };
    if (adopt) {
      const i = await client.query(
        `update income_record set daily_cash_flow_id = $1
          where income_date = $2 and daily_cash_flow_id is null returning id`, [shiftId, shiftDate]);
      const e = await client.query(
        `update expense_record set daily_cash_flow_id = $1
          where expense_date = $2 and daily_cash_flow_id is null returning id`, [shiftId, shiftDate]);
      adopted = { income: i.rowCount, expenses: e.rowCount };
    }
    return { shiftId, adopted };
  });

  const { rows } = await pool.query('select * from v_daily_cash_flow where id = $1', [result.shiftId]);
  res.status(201).json({ ...rows[0], adopted: result.adopted });
}));

router.patch('/shifts/:id', handle(async (req, res) => {
  const sid = id(req.params.id);
  if (!sid) throw new BadRequest('Invalid id');
  const body = req.body || {};
  const times = shiftTimes(body);
  const shiftDate = body.shiftDate ? requiredDate(body.shiftDate, 'shiftDate') : null;

  const updated = await withTransaction(async (client) => {
    const sets = ['clock_in = $2', 'clock_out = $3', 'total_shift_miles = $4', 'doordash_dash_time_hours = $5'];
    const vals = [
      sid, times.clock_in, times.clock_out,
      optionalNumber(body.totalShiftMiles, 'totalShiftMiles', { min: 0 }) ?? 0,
      optionalNumber(body.doordashDashTimeHours, 'doordashDashTimeHours', { min: 0 }) ?? 0
    ];
    // Moving a shift to another date moves it to that date's week too.
    if (shiftDate) {
      const weekId = await weekForDate(client, shiftDate);
      sets.push(`shift_date = $${vals.length + 1}`); vals.push(shiftDate);
      sets.push(`weekly_cash_flow_id = $${vals.length + 1}`); vals.push(weekId);
    }
    const { rows } = await client.query(
      `update daily_cash_flow set ${sets.join(', ')} where id = $1 returning id`, vals);
    return rows.length > 0;
  });

  if (!updated) return res.status(404).json({ error: 'No shift with that id' });
  const { rows } = await pool.query('select * from v_daily_cash_flow where id = $1', [sid]);
  res.json(rows[0]);
}));

/**
 * Delete a shift. Its income and expenses are kept and unlinked, never removed —
 * losing a delivery because a shift record was tidied up is not a trade anyone
 * would make knowingly, and the schema's ON DELETE SET NULL says the same.
 */
router.delete('/shifts/:id', handle(async (req, res) => {
  const sid = id(req.params.id);
  if (!sid) throw new BadRequest('Invalid id');
  const result = await withTransaction(async (client) => {
    const counts = await client.query(
      `select (select count(*)::int from income_record where daily_cash_flow_id = $1) as income,
              (select count(*)::int from expense_record where daily_cash_flow_id = $1) as expenses`, [sid]);
    const { rows } = await client.query(
      'delete from daily_cash_flow where id = $1 returning record_no', [sid]);
    return rows.length ? { deleted: rows[0].record_no, unlinked: counts.rows[0] } : null;
  });
  if (!result) return res.status(404).json({ error: 'No shift with that id' });
  res.json(result);
}));

// ---------------------------------------------------------------------------
// What the filters need to render
// ---------------------------------------------------------------------------

router.get('/meta', handle(async (req, res) => {
  const [bounds, unlinked, open, levels] = await Promise.all([
    pool.query(`select min(income_date) as first, max(income_date) as last,
                       count(*)::int as income_count from income_record`),
    pool.query(`select (select count(*)::int from income_record where daily_cash_flow_id is null) as income,
                       (select count(*)::int from expense_record where daily_cash_flow_id is null) as expenses`),
    pool.query(`select id, record_no, shift_date, clock_in from v_daily_cash_flow where is_open limit 1`),
    // Whatever levels the records actually carry, most used first so UberX leads.
    pool.query(`select uber_level as level from income_record
                 where coalesce(uber_level, '') <> ''
                 group by uber_level order by count(*) desc, uber_level`)
  ]);
  res.json({
    sources: SOURCES,
    expenseTypes: EXPENSE_TYPES,
    uberLevels: levels.rows.map(r => r.level),
    // The filter offers only levels some record carries; the form offers all of them.
    uberLevelChoices: UBER_LEVELS,
    noLevel: NO_LEVEL,
    dateRange: bounds.rows[0],
    unlinked: unlinked.rows[0],
    openShift: open.rows[0] || null,
    today: (await pool.query(`select (now() at time zone $1)::date as d`, [TZ])).rows[0].d
  });
}));

// ---------------------------------------------------------------------------
// Reading: weeks, months, drill-down and the per-service breakdown
// ---------------------------------------------------------------------------
// Everything below is read-only. The record screens can already create and
// correct; what was missing was any way to look at a record and the records
// underneath it without opening an edit form, and any month grain at all.

/** One week with the shifts inside it. */
router.get('/weeks', handle(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 60, 200);
  const f = filters();
  if (req.query.q) f.addAny(searchParts(req.query.q, SEARCH.week));
  const { clause, params } = f;
  const { rows } = await pool.query(
    `select w.* from v_weekly_cash_flow w ${clause}
      order by start_date desc
      limit ${limit}`, params);
  res.json({ weeks: rows });
}));

/**
 * The header's find box: one query across every record type, each read by its
 * own number, amounts, dates and text (searchParts with related off, so DCF-0119
 * is the shift and not its deliveries). A handful per type; the list tabs page
 * the rest. `exact` marks a hit whose record number is the one typed, so the
 * page can open it straight away even when an amount also matched.
 */
const FIND_PER_TYPE = 8;
const FIND = [
  ['income', SEARCH.income, `select r.id, r.record_no, r.income_date as date,
                                    coalesce(nullif(r.store, ''), r.source) as label,
                                    r.total_earnings as amount
                               from income_record r`],
  ['expense', SEARCH.expense, `select e.id, e.record_no, e.expense_date as date,
                                      coalesce(nullif(e.store, ''), e.type, 'Expense') as label,
                                      e.amount
                                 from expense_record e`],
  ['shift', SEARCH.shift, `select v.id, v.record_no, v.shift_date as date,
                                  v.day_of_week as label, v.total_income as amount
                             from v_daily_cash_flow v`],
  ['week', SEARCH.week, `select w.id, w.record_no, w.start_date as date,
                                'Week to ' || w.end_date as label, w.weekly_total_income as amount
                           from v_weekly_cash_flow w`]
];

router.get('/find', handle(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (!q) return res.json({ q, hits: [], more: {} });

  const typed = q.match(/^([a-z]{3})?[\s#-]*(\d{1,6})$/i);
  const isExact = no => !!typed && no.endsWith('-' + typed[2].replace(/^0+(?=\d)/, '').padStart(4, '0'))
    && (!typed[1] || no.startsWith(typed[1].toUpperCase() + '-'));

  const results = await Promise.all(FIND.map(async ([kind, t, sql]) => {
    const f = filters();
    f.addAny(searchParts(q, t, { related: false }));
    const { rows } = await pool.query(
      `${sql} ${f.clause} order by date desc, id desc limit ${FIND_PER_TYPE + 1}`, f.params);
    return { kind, rows };
  }));

  const hits = [];
  const more = {};
  for (const { kind, rows } of results) {
    more[kind] = rows.length > FIND_PER_TYPE;
    for (const r of rows.slice(0, FIND_PER_TYPE)) hits.push({ kind, ...r, exact: isExact(r.record_no) });
  }
  hits.sort((a, b) => Number(b.exact) - Number(a.exact));
  res.json({ q, hits, more });
}));

router.get('/weeks/:id', handle(async (req, res) => {
  const weekId = id(req.params.id);
  const { rows } = await pool.query('select * from v_weekly_cash_flow where id = $1', [weekId]);
  if (!rows.length) return res.status(404).json({ error: 'No such week.' });

  const shifts = await pool.query(
    `select v.*,
            (select count(*)::int from income_record i where i.daily_cash_flow_id = v.id) as income_count,
            (select count(*)::int from expense_record e where e.daily_cash_flow_id = v.id) as expense_count
       from v_daily_cash_flow v
      where v.weekly_cash_flow_id = $1
      order by shift_date asc`, [weekId]);

  const bySource = await pool.query(
    `select source,
            round(sum(income), 2)        as income,
            sum(deliveries)::int         as deliveries,
            round(sum(hours), 2)         as hours,
            round(sum(income_timed), 2)  as income_timed,
            sum(deliveries_timed)::int   as deliveries_timed
       from v_income_by_source_day
      where day between $1 and $2
      group by source
      order by 2 desc`, [rows[0].start_date, rows[0].end_date]);

  res.json({ week: rows[0], shifts: shifts.rows, bySource: bySource.rows });
}));

/** One shift with every child record, which is the drill-down the org had. */
router.get('/shifts/:id', handle(async (req, res) => {
  const shiftId = id(req.params.id);
  const { rows } = await pool.query('select * from v_daily_cash_flow_all where id = $1', [shiftId]);
  if (!rows.length) return res.status(404).json({ error: 'No such shift.' });

  const income = await pool.query(
    `select * from v_income_record where daily_cash_flow_id = $1
      order by income_date asc, id asc`, [shiftId]);
  const expenses = await pool.query(
    `select * from expense_record where daily_cash_flow_id = $1
      order by expense_date asc, id asc`, [shiftId]);

  let week = null;
  if (rows[0].weekly_cash_flow_id) {
    const w = await pool.query('select * from v_weekly_cash_flow where id = $1', [rows[0].weekly_cash_flow_id]);
    week = w.rows[0] || null;
  }

  res.json({ shift: rows[0], week, income: income.rows, expenses: expenses.rows });
}));

/** One income record on its own, with the shift it belongs to. */
router.get('/income/:id', handle(async (req, res) => {
  const recordId = id(req.params.id);
  const { rows } = await pool.query('select * from v_income_record where id = $1', [recordId]);
  if (!rows.length) return res.status(404).json({ error: 'No such income record.' });
  let shift = null;
  if (rows[0].daily_cash_flow_id) {
    const d = await pool.query('select * from v_daily_cash_flow_all where id = $1', [rows[0].daily_cash_flow_id]);
    shift = d.rows[0] || null;
  }
  res.json({ income: rows[0], shift });
}));

/** One expense on its own, with its shift - the same shape as an income record,
    so the detail panel and its back button treat the two alike. */
router.get('/expenses/:id', handle(async (req, res) => {
  const recordId = id(req.params.id);
  const { rows } = await pool.query(
    `select e.*, d.record_no as shift_record_no
       from expense_record e
       left join daily_cash_flow d on d.id = e.daily_cash_flow_id
      where e.id = $1`, [recordId]);
  if (!rows.length) return res.status(404).json({ error: 'No such expense record.' });
  let shift = null;
  if (rows[0].daily_cash_flow_id) {
    const d = await pool.query('select * from v_daily_cash_flow_all where id = $1', [rows[0].daily_cash_flow_id]);
    shift = d.rows[0] || null;
  }
  res.json({ expense: rows[0], shift });
}));

/**
 * The screenshot an income record was read from.
 *
 * No column holds it: `external_id` is `pixit-<extraction id>-<row>` and the file
 * is named for that extraction id, so the link is already in the data. Several
 * records read off one screenshot therefore all resolve to the same image, which
 * is the truth of it — one dash summary really is several deliveries.
 */
// Expenses use exactly the same link: Pixit has always given a pushed receipt an
// external_id of pixit-<extraction id>-0 and copied its JPEG here, so 41 of the 48
// Pixit expenses already had their receipt on disk with no way to see it. The
// table name comes from this fixed pair, never from the request.
const shotRoute = (table, noun) => handle(async (req, res) => {
  const recordId = id(req.params.id);
  const { rows } = await pool.query(`select external_id from ${table} where id = $1`, [recordId]);
  if (!rows.length) return res.status(404).json({ error: `No such ${noun} record.` });

  const extId = rows[0].external_id || '';
  const m = extId.match(/^pixit-([0-9a-f-]{36})-\d+$/i);
  if (!m) return res.status(404).json({ error: 'This record did not come from a screenshot.' });

  const file = path.join(SHOT_DIR, `${m[1]}.jpg`);
  try { await fsp.access(file); }
  catch { return res.status(404).json({ error: 'No screenshot was kept for this record.' }); }

  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.type('image/jpeg').sendFile(file);
});

router.get('/income/:id/shot', shotRoute('income_record', 'income'));
router.get('/expenses/:id/shot', shotRoute('expense_record', 'expense'));

/**
 * What the reporting deliberately leaves out. The pre-shift bulk import is real
 * money Patrick earned, but it hangs off one placeholder shift with no hours, so
 * including it made every rate meaningless. Reported here so the difference
 * between this and total income is explainable rather than a silent gap.
 */
router.get('/excluded', handle(async (_req, res) => {
  const { rows } = await pool.query('select * from v_excluded_bulk_import order by income desc');
  const total = rows.reduce((a, r) => a + Number(r.income), 0);
  res.json({
    bySource: rows,
    records: rows.reduce((a, r) => a + Number(r.records), 0),
    income: Number(total.toFixed(2)),
    first_date: rows.length ? rows.map(r => r.first_date).sort()[0] : null,
    last_date: rows.length ? rows.map(r => r.last_date).sort().slice(-1)[0] : null
  });
}));

/**
 * Everything the dashboard shows, in one request.
 *
 * One endpoint rather than ten, because this is the first thing loaded on a phone
 * on mobile data, and ten round trips is the difference between a glance and a wait.
 *
 * Four rules run through all of it, each one a figure this dataset would otherwise
 * get confidently wrong:
 *
 * 1. No rate is ever read from a view column. earnings_per_shift_hour and friends
 *    are CASE ... ELSE 0, so a missing denominator arrives as a confident zero -
 *    WCF-0010 serves 0 against a real $224.06 week. Every rate here is computed
 *    from its raw pair, and is null when the denominator is missing.
 *
 * 2. Comparisons are same-elapsed-days. A month that is nine days old is compared
 *    against the first nine days of last month, never against a finished one.
 *
 * 3. An hourly figure divides only income from shifts that actually have hours.
 *    Seven shifts carry earnings with no clock-out; counting their money in the
 *    numerator and not their hours in the denominator inflates the rate, and does
 *    so further every time one is missed.
 *
 * 4. Shifts and days are counted separately. Two shifts share 2026-08-25, so
 *    count(*) is shifts and count(distinct shift_date) is days. Calling either
 *    "days worked" reports 39 days in a 31-day May.
 */
// ---------------------------------------------------------------------------
// Uber Pro
// ---------------------------------------------------------------------------
// From Uber's "How Uber Pro works" screen, 2026-11-03. Status rides on all five,
// but points are the only one Patforce records, so the dashboard judges by points
// and says so; the rest are kept here so the card can name them.
const UBER_PRO_TIERS = [
  { name: 'Blue',     points: 0 },
  { name: 'Gold',     points: 25,   acceptance: 25, cancellation: 8, rating: 4.85, drivingScore: 75 },
  { name: 'Platinum', points: 400,  acceptance: 70, cancellation: 4, rating: 4.85, drivingScore: 85 },
  { name: 'Diamond',  points: 1000, acceptance: 70, cancellation: 4, rating: 4.85, drivingScore: 85 }
];

/** Uber Pro's fixed periods: Nov-Jan, Feb-Apr, May-Jul, Aug-Oct. */
function uberProPeriod(todayIso) {
  const [y, m] = todayIso.split('-').map(Number);
  const startMonth = m === 1 ? 11 : [11, 8, 5, 2].find(s => m >= s);
  const startYear = m === 1 ? y - 1 : y;
  const start = new Date(Date.UTC(startYear, startMonth - 1, 1));
  const end = new Date(Date.UTC(startYear, startMonth - 1 + 3, 0));   // day 0 = last of the month before
  const iso = d => d.toISOString().slice(0, 10);
  return { start: iso(start), end: iso(end) };
}

async function uberProStatus(todayIso) {
  const { start, end } = uberProPeriod(todayIso);
  const { rows: [r] } = await pool.query(
    `select coalesce(sum(uber_points), 0)::int                       as points,
            count(*)::int                                            as rides,
            -- A cancellation can earn nothing, so it is not a gap in the count.
            count(*) filter (where uber_points is null
                               and coalesce(uber_level, '') <> 'Cancellation Fee')::int as missing
       from income_record
      where source in ('Uber', 'Uber Eats') and income_date between $1 and $2`, [start, end]);
  const points = r.points;
  const reached = UBER_PRO_TIERS.filter(t => points >= t.points).pop();
  const next = UBER_PRO_TIERS.find(t => t.points > points) || null;
  const daysLeft = Math.round((Date.parse(end) - Date.parse(todayIso)) / 86400000) + 1;
  const toGo = next ? next.points - points : 0;
  return {
    period: { start, end, daysLeft },
    points, rides: r.rides, missingPoints: r.missing,
    tier: reached.name,
    next: next ? { name: next.name, points: next.points, toGo,
                   perDay: daysLeft > 0 ? Number((toGo / daysLeft).toFixed(1)) : null } : null,
    tiers: UBER_PRO_TIERS
  };
}

router.get('/dashboard', handle(async (_req, res) => {
  const { rows: [d] } = await pool.query(
    `select (now() at time zone $1)::date                                        as today,
            date_trunc('week',  (now() at time zone $1)::date)::date            as week_start,
            date_trunc('week',  (now() at time zone $1)::date)::date - 7        as prev_week_start,
            date_trunc('month', (now() at time zone $1)::date)::date            as month_start,
            (date_trunc('month', (now() at time zone $1)::date) - interval '1 month')::date as prev_month_start,
            ((now() at time zone $1)::date - date_trunc('week',  (now() at time zone $1)::date)::date)::int  as into_week,
            ((now() at time zone $1)::date - date_trunc('month', (now() at time zone $1)::date)::date)::int  as into_month,
            extract(day from (date_trunc('month', (now() at time zone $1)::date) + interval '1 month - 1 day'))::int as days_in_month,
            to_char((now() at time zone $1)::date, 'FMMonth')                   as month_name`,
    [TZ]);

  const iso = v => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
  const shift = (isoDate, n) => {
    const x = new Date(isoDate + 'T00:00:00Z');
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };

  const today = iso(d.today);
  const weekStart = iso(d.week_start);
  const prevWeekStart = iso(d.prev_week_start);
  const monthStart = iso(d.month_start);
  const prevMonthStart = iso(d.prev_month_start);

  /** Money and counts for a date range. Rates are computed, never read. */
  const window = async (from, to) => {
    const { rows: [r] } = await pool.query(
      `select round(coalesce(sum(total_income), 0), 2)                          as income,
              round(coalesce(sum(total_expenses), 0), 2)                        as expenses,
              count(*)::int                                                     as shifts,
              count(distinct shift_date)::int                                   as days,
              round(coalesce(sum(shift_hours_exact), 0), 2)                     as hours,
              -- Only the money whose shift actually recorded hours. Rule 3.
              round(coalesce(sum(total_income) filter (where shift_hours_exact > 0), 0), 2) as income_with_hours,
              -- Named separately from the shift count because the hourly figure
              -- these only: calling 184.71 hours "across every shift" when seven of
              -- the 82 contributed none is the exact overstatement this page exists
              -- to avoid.
              count(*) filter (where shift_hours_exact > 0)::int              as shifts_with_hours
         from v_daily_cash_flow_raw
        where not is_placeholder and shift_date between $1 and $2`, [from, to]);
    return { ...r, from, to };
  };

  const [week, weekPrior, month, monthPrior, allTime] = await Promise.all([
    window(weekStart, today),
    window(prevWeekStart, shift(prevWeekStart, d.into_week)),
    window(monthStart, today),
    // least() so a 31st-of-the-month view cannot spill past the end of a short month.
    pool.query(`select least($1::date + $2::int, (date_trunc('month', $1::date) + interval '1 month - 1 day')::date)::date as e`,
      [prevMonthStart, d.into_month]).then(r => window(prevMonthStart, iso(r.rows[0].e))),
    window('2000-01-01', today)
  ]);

  // The hero. The shift row itself, not the day: DCF-0092 and DCF-0093 share
  // 2026-08-25, and summing them under the label "last shift" prints a day.
  // No income filter: a shift that genuinely earned nothing is a real shift, and
  // skipping it puts an older one under a label reading "last shift". The page
  // decides what to lead with; today with nothing on it yet is the one case it
  // steps past, because at 7am that is not a zero, it is a day not started.
  const { rows: lastShifts } = await pool.query(
    `select id, record_no, shift_date, day_of_week, is_open, clock_in, clock_out,
            shift_hours, total_income
       from v_daily_cash_flow
      order by shift_date desc, clock_in desc nulls last, id desc
      limit 4`);

  // The other half of the rule above. When the card is labelled "Today so far"
  // the label promises the day, so it has to be the day: 2026-10-16 had DCF-0141
  // and DCF-0142, and showing only the open one printed $49.48 against a real
  // $113.46. Summed here rather than from recentShifts, whose four rows would
  // silently drop shifts on a busy day. The two most recent dates with any shift:
  // today (if it has one) and the day it is measured against.
  const { rows: recentDays } = await pool.query(
    `select shift_date as day,
            round(sum(total_income), 2) as income,
            count(*)::int               as shifts,
            bool_or(is_open)            as open
       from v_daily_cash_flow
      where shift_date <= $1 and not is_placeholder
      group by shift_date
      order by shift_date desc
      limit 2`, [today]);

  // Per service. Delivery count and income are measured identically for every
  // service; hours are not, so $ per delivery is the only fair cross-app rate.
  const { rows: bySource } = await pool.query(
    `select source,
            round(sum(income), 2) as income,
            sum(deliveries)::int  as deliveries
       from v_income_by_source_day
      group by source order by 2 desc`);
  const sourceTotal = bySource.reduce((a, b) => a + Number(b.income), 0);

  // Six months on a generated axis. Without generate_series, June 2026 - which has
  // no row at all - simply vanishes and May sits next to July, turning a nine-week
  // stop into a smooth decline.
  const { rows: months } = await pool.query(
    `select to_char(m, 'Mon') as label, m::date as month_start,
            v.total_income as income, v.shifts_worked as shifts,
            -- Hours and the rate come off the view rather than being divided here,
            -- so the rate chart cannot disagree with the reports page.
            v.shift_hours as hours, v.earnings_per_shift_hour as per_hour,
            (m = date_trunc('month', $1::date)) as current
       from generate_series(date_trunc('month', $1::date) - interval '5 months',
                            date_trunc('month', $1::date), interval '1 month') m
       left join v_month_cash_flow v on v.month_start = m::date
      order by m`, [today]);

  // The week's shape, day by day. The week tile already knows its total; this is
  // what turns that total into something you can see a Thursday dip in. Generated
  // so a day off is a gap in the row rather than a missing bar nobody notices.
  const { rows: weekDays } = await pool.query(
    `select d::date                                          as day,
            to_char(d, 'Dy')                                 as label,
            coalesce(round(sum(v.total_income), 2), 0)       as income,
            coalesce(round(sum(v.shift_hours_exact), 2), 0)  as hours,
            (d::date = $2::date)                             as today
       from generate_series($1::date, $2::date, interval '1 day') d
       left join v_daily_cash_flow_raw v
              on v.shift_date = d::date and not v.is_placeholder
      group by d order by d`, [weekStart, today]);

  // Costs read expense_record directly over the same range the tile names, so the
  // figure reconciles with the Expenses tab. v_month_cash_flow's month rows sum to
  // less than the expenses logged, because some fall on no month row at all.
  const { rows: costCats } = await pool.query(
    `select coalesce(type, 'uncategorised') as type, round(sum(amount), 2) as amount
       from expense_record where expense_date between $1 and $2
      group by 1 order by 2 desc`, [monthStart, today]);
  const { rows: [charging] } = await pool.query(
    `select max(expense_date) as last_date,
            ($1::date - max(expense_date))::int as days_ago
       from expense_record where type = 'Charging'`, [today]);

  // Things worth a minute. Each is a real state, and the wording of each depends on
  // which one it is: a shift still running is not a shift someone forgot to close.
  const { rows: needsClockOut } = await pool.query(
    `select record_no, shift_date, total_income
       from v_daily_cash_flow
      where not is_open and clock_out is not null
        and shift_hours = 0 and total_income > 0
      order by shift_date desc`);
  const { rows: neverClocked } = await pool.query(
    `select record_no, shift_date, total_income
       from v_daily_cash_flow
      where clock_in is null and clock_out is null and total_income > 0
      order by shift_date desc`);
  const { rows: [open] } = await pool.query(
    `select record_no, shift_date, clock_in, total_income
       from v_daily_cash_flow where is_open limit 1`);
  // The amount matters, not just the count. Income with no shift is counted by
  // v_income_by_source_day (which joins loosely) but invisible to every figure
  // derived from v_daily_cash_flow_raw, so an unlinked record makes two totals on
  // this page disagree. Surfacing the money is what makes that legible.
  const { rows: [unlinked] } = await pool.query(
    `select (select count(*)::int from income_record where daily_cash_flow_id is null)  as income,
            (select count(*)::int from expense_record where daily_cash_flow_id is null) as expenses,
            (select round(coalesce(sum(total_earnings), 0), 2) from income_record
              where daily_cash_flow_id is null)                                          as income_amount`);

  // Freshness. Without it, "last shift Tuesday" on a Thursday reads the same whether
  // he did not drive or the push pipeline is down.
  // Counted in weekdays, because he has never worked a weekend: measured in clock
  // hours, every Monday morning is 60 hours past Friday and the page would cry
  // "nothing new since" when nothing is wrong.
  const { rows: [fresh] } = await pool.query(
    `with last as (select max(created_at) as ts from income_record)
     select ts as last_record,
            round(extract(epoch from (now() - ts)) / 3600.0, 1) as hours_ago,
            (select count(*) from generate_series((ts at time zone $1)::date, $2::date, interval '1 day') d
              where extract(isodow from d) < 6)::int - 1 as weekdays_ago
       from last`, [TZ, today]);

  const { rows: excluded } = await pool.query('select * from v_excluded_bulk_import');
  const { rows: [firstDay] } = await pool.query(
    `select min(shift_date) as since from daily_cash_flow where not is_placeholder`);

  const rate = (num, den) => (Number(den) > 0 ? Number((Number(num) / Number(den)).toFixed(2)) : null);
  const sum = (rows, k) => rows.reduce((a, r) => a + Number(r[k] || 0), 0);

  // The hourly figure is gated, not caveated away. Below either floor it is not a
  // rate, and the page says so instead of printing one.
  const coverage = Number(allTime.income) > 0
    ? Math.round(100 * Number(allTime.income_with_hours) / Number(allTime.income)) : 0;
  const hourly = (Number(allTime.hours) >= 1 && coverage >= 60)
    ? rate(allTime.income_with_hours, allTime.hours) : null;

  res.json({
    today,
    monthName: d.month_name,
    freshness: {
      lastRecord: fresh.last_record,
      hoursAgo: fresh.hours_ago === null ? null : Number(fresh.hours_ago),
      weekdaysAgo: fresh.weekdays_ago === null ? null : Math.max(0, Number(fresh.weekdays_ago))
    },
    recentShifts: lastShifts,
    recentDays: recentDays.map(r => ({
      day: iso(r.day), income: Number(r.income), shifts: r.shifts, open: r.open
    })),
    week: {
      ...week, dayOfWeek: d.into_week + 1, prior: weekPrior,
      delta: Number((Number(week.income) - Number(weekPrior.income)).toFixed(2))
    },
    month: {
      ...month, dayOfMonth: d.into_month + 1, daysInMonth: d.days_in_month, prior: monthPrior,
      delta: Number((Number(month.income) - Number(monthPrior.income)).toFixed(2))
    },
    perShift: {
      month: rate(month.income, month.shifts), monthShifts: month.shifts,
      allTime: rate(allTime.income, allTime.shifts), allShifts: allTime.shifts
    },
    perHour: {
      rate: hourly, coverage, hours: Number(allTime.hours),
      shiftsWithHours: allTime.shifts_with_hours, shifts: allTime.shifts,
      incomeWithHours: Number(allTime.income_with_hours), income: Number(allTime.income)
    },
    bySource: bySource.map(b => ({
      ...b,
      perDelivery: rate(b.income, b.deliveries),
      share: sourceTotal > 0 ? Math.round(100 * Number(b.income) / sourceTotal) : 0
    })),
    months: months.map(m => ({
      label: m.label, monthStart: iso(m.month_start), current: m.current,
      income: m.income === null ? null : Number(m.income),
      shifts: m.shifts === null ? null : Number(m.shifts),
      hours: m.hours === null ? null : Number(m.hours),
      perHour: m.per_hour === null ? null : Number(m.per_hour)
    })),
    weekDays: weekDays.map(w => ({
      day: iso(w.day), label: w.label, today: w.today,
      income: Number(w.income), hours: Number(w.hours)
    })),
    uberPro: await uberProStatus(today),
    costs: {
      month: Number(sum(costCats, 'amount').toFixed(2)),
      categories: costCats,
      lastCharging: charging.last_date ? iso(charging.last_date) : null,
      chargingDaysAgo: charging.days_ago === null ? null : Number(charging.days_ago)
    },
    attention: {
      needsClockOut: needsClockOut.length ? {
        count: needsClockOut.length,
        income: Number(sum(needsClockOut, 'total_income').toFixed(2)),
        from: iso(needsClockOut[needsClockOut.length - 1].shift_date),
        to: iso(needsClockOut[0].shift_date)
      } : null,
      neverClocked: neverClocked.length ? {
        count: neverClocked.length,
        income: Number(sum(neverClocked, 'total_income').toFixed(2))
      } : null,
      openShift: open || null,
      unlinked: (unlinked.income || unlinked.expenses)
        ? { ...unlinked, income_amount: Number(unlinked.income_amount) } : null
    },
    scope: {
      since: firstDay.since ? iso(firstDay.since) : null,
      income: Number(allTime.income), shifts: allTime.shifts,
      excluded: excluded.length ? {
        income: Number(sum(excluded, 'income').toFixed(2)),
        records: excluded.reduce((a, r) => a + Number(r.records), 0),
        from: iso(excluded.map(r => iso(r.first_date)).sort()[0]),
        to: iso(excluded.map(r => iso(r.last_date)).sort().slice(-1)[0])
      } : null
    }
  });
}));

router.get('/months', handle(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 36, 120);
  const { rows } = await pool.query(
    `select * from v_month_cash_flow order by month_start desc limit ${limit}`);
  res.json({ months: rows });
}));

/**
 * A date range's totals and rates, exactly as the Report tab has always shown
 * them. Shared by /period and /report so the two can never disagree. Rates are
 * divided here from the raw pair and are null, never 0, without a denominator.
 */
async function periodTotals(start, end) {
  const { rows: [t] } = await pool.query(
    `select round(coalesce(sum(total_income), 0), 2)            as total_income,
            round(coalesce(sum(total_expenses), 0), 2)          as total_expenses,
            round(coalesce(sum(total_income - total_expenses), 0), 2) as net_profit,
            round(coalesce(sum(shift_hours), 0), 2)             as shift_hours,
            round(coalesce(sum(total_active_time_hours), 0), 2) as active_hours,
            round(coalesce(sum(total_shift_miles), 0), 2)       as shift_miles,
            -- Dates driven, not clock-ins. count(*) here read 39 days out of a
            -- 31-day May, because a second shift on a date is a second shift,
            -- not a second day.
            count(distinct shift_date)::int                      as days_worked,
            count(*)::int                                        as shifts_worked
       from v_daily_cash_flow_raw
      where not is_placeholder and shift_date between $1 and $2`, [start, end]);
  return {
    ...t,
    earnings_per_active_hour: Number(t.active_hours) > 0
      ? Number((Number(t.total_income) / Number(t.active_hours)).toFixed(2)) : null,
    earnings_per_shift_hour: Number(t.shift_hours) > 0
      ? Number((Number(t.total_income) / Number(t.shift_hours)).toFixed(2)) : null,
    earnings_per_mile: Number(t.shift_miles) > 0
      ? Number((Number(t.total_income) / Number(t.shift_miles)).toFixed(2)) : null
  };
}

/**
 * Any day, week or month by date - the search behind "show me this week".
 *
 * The per-service rate divides income_timed rather than income, because most
 * historical records carry no Time_Taken and dividing all the money by the few
 * hours recorded reports a rate several times what was really earned. Coverage
 * is returned alongside so a thin figure can be shown as thin.
 */
router.get('/period', handle(async (req, res) => {
  // from/to is any span of days, for the report sections the redesigned Report
  // tab keeps below its new ones: they have to cover exactly the days the new
  // part shows, and "All time" or "last week" is no single day, week or month.
  const ranged = req.query.from !== undefined || req.query.to !== undefined;
  const grain = ranged ? 'range' : String(req.query.grain || 'day').toLowerCase();
  if (!ranged && !['day', 'week', 'month'].includes(grain)) {
    throw new BadRequest('grain must be day, week or month.', 'grain');
  }
  const date = ranged ? null : requiredDate(req.query.date, 'date');

  let start, end, label;
  if (ranged) {
    start = requiredDate(req.query.from, 'from');
    end = requiredDate(req.query.to, 'to');
    if (end < start) throw new BadRequest('to must not be before from.', 'to');
    label = start === end ? start : `${start} to ${end}`;
  } else if (grain === 'day') {
    start = end = date;
    label = date;
  } else if (grain === 'week') {
    // Weeks start Monday here, as they do everywhere else in this schema.
    const r = await pool.query(
      `select (date_trunc('week', $1::date))::date as s,
              (date_trunc('week', $1::date) + interval '6 days')::date as e`, [date]);
    start = r.rows[0].s; end = r.rows[0].e;
    label = `Week of ${start}`;
  } else {
    const r = await pool.query(
      `select (date_trunc('month', $1::date))::date as s,
              (date_trunc('month', $1::date) + interval '1 month - 1 day')::date as e,
              to_char($1::date, 'FMMonth YYYY') as l`, [date]);
    start = r.rows[0].s; end = r.rows[0].e; label = r.rows[0].l;
  }

  const totals = await periodTotals(start, end);

  const bySource = await pool.query(
    `select source,
            round(sum(income), 2)       as income,
            sum(deliveries)::int        as deliveries,
            round(sum(hours), 2)        as hours,
            round(sum(income_timed), 2) as income_timed,
            sum(deliveries_timed)::int  as deliveries_timed
       from v_income_by_source_day
      where day between $1 and $2
      group by source
      order by 2 desc`, [start, end]);

  const shifts = await pool.query(
    `select v.*,
            (select count(*)::int from income_record i where i.daily_cash_flow_id = v.id) as income_count,
            (select count(*)::int from expense_record e where e.daily_cash_flow_id = v.id) as expense_count
       from v_daily_cash_flow v
      where shift_date between $1 and $2
      order by shift_date asc, clock_in asc nulls last`, [start, end]);

  const expenses = await pool.query(
    `select type, round(sum(amount), 2) as amount, count(*)::int as count
       from expense_record
      where expense_date between $1 and $2
      group by type order by 2 desc`, [start, end]);

  res.json({
    grain, label, start, end,
    totals,
    bySource: bySource.rows.map(r => ({
      ...r,
      per_hour: Number(r.hours) > 0
        ? Number((Number(r.income_timed) / Number(r.hours)).toFixed(2)) : null,
      coverage: Number(r.deliveries) > 0
        ? Math.round(100 * Number(r.deliveries_timed) / Number(r.deliveries)) : 0
    })),
    shifts: shifts.rows,
    expensesByType: expenses.rows
  });
}));

/**
 * Do airport rides and reserved rides pay more than the ordinary ones?
 *
 * Uber rides only - a delivery is never either, and mixing them in would make
 * "ordinary" mean something different every week. A reserved ride to the airport
 * is in both groups, so the two are each compared with rides that are neither,
 * never with each other, and the overlap is counted so the page can say so.
 *
 * Three rates, each from its raw pair and each only over the rides that have the
 * denominator, the same rule as the per-service hourly figure: a ride with no
 * trip time recorded contributes nothing to $/hour rather than free money.
 * The hour is trip time off the receipt - the drive to a reservation and the
 * wait for it are not on it, and the page says so.
 *
 * from/to are optional; without them it is every ride on a real shift, which is
 * the question as asked ("on average"). The bulk import is left out as everywhere
 * else. April and May 2026 are in: Patrick confirmed that was real driving.
 */
router.get('/ride-types', handle(async (req, res) => {
  const from = req.query.from ? requiredDate(req.query.from, 'from') : '2000-01-01';
  const to = req.query.to ? requiredDate(req.query.to, 'to') : '2999-12-31';
  const { groups, both, since } = await rideTypeGroups(from, to);
  res.json({ from: req.query.from || null, to: req.query.to || null, since, groups, both });
}));

/** The figures behind /ride-types, shared with /report. */
async function rideTypeGroups(from, to) {
  const { rows } = await pool.query(
    `with rides as (
       select r.*
         from income_record r
         left join daily_cash_flow d on d.id = r.daily_cash_flow_id
        where r.source = 'Uber'
          and not coalesce(d.is_placeholder, false)
          and r.income_date between $1 and $2
     ), measured as (
       select *, coalesce(nullif(total_miles, 0), nullif(miles_driven, 0)) as trip_miles from rides
     ), grouped as (
       select 'regular' as kind, * from measured where not is_airport and not is_reservation
       union all select 'airport', * from measured where is_airport
       union all select 'reservation', * from measured where is_reservation
     )
     select kind,
            count(*)::int                                                        as rides,
            round(coalesce(sum(total_earnings), 0), 2)                           as earnings,
            round(coalesce(sum(total_earnings) filter (where time_taken_minutes > 0), 0), 2) as earnings_timed,
            round(coalesce(sum(time_taken_minutes) filter (where time_taken_minutes > 0), 0) / 60.0, 4) as hours,
            count(*) filter (where time_taken_minutes > 0)::int                  as rides_timed,
            -- The whole trip where the receipt shows it, miles driven where that is
            -- all there is: the same miles as the ride mix above it on the page.
            round(coalesce(sum(total_earnings) filter (where trip_miles is not null), 0), 2) as earnings_mileaged,
            round(coalesce(sum(trip_miles), 0), 2)                               as miles,
            count(trip_miles)::int                                               as rides_mileaged,
            min(income_date) as first_date, max(income_date) as last_date
       from grouped group by kind`,
    [from, to]);

  const { rows: [both] } = await pool.query(
    `select count(*)::int as n from income_record r
       left join daily_cash_flow d on d.id = r.daily_cash_flow_id
      where r.source = 'Uber' and r.is_airport and r.is_reservation
        and not coalesce(d.is_placeholder, false)
        and r.income_date between $1 and $2`, [from, to]);

  const rate = (num, den) => (Number(den) > 0 ? Number((Number(num) / Number(den)).toFixed(2)) : null);
  const pct = (v, base) => (v !== null && base) ? Math.round(100 * (v - base) / base) : null;
  const byKind = Object.fromEntries(rows.map(r => [r.kind, r]));

  const shape = kind => {
    const r = byKind[kind] || { rides: 0, earnings: 0, earnings_timed: 0, hours: 0, rides_timed: 0,
                                earnings_mileaged: 0, miles: 0, rides_mileaged: 0 };
    return {
      kind,
      rides: r.rides,
      earnings: Number(r.earnings),
      perRide: rate(r.earnings, r.rides),
      perHour: rate(r.earnings_timed, r.hours),
      perMile: rate(r.earnings_mileaged, r.miles),
      ridesTimed: r.rides_timed,
      ridesMileaged: r.rides_mileaged,
      firstDate: r.first_date || null,
      lastDate: r.last_date || null
    };
  };

  const regular = shape('regular');
  const groups = [regular, shape('airport'), shape('reservation')].map(g => ({
    ...g,
    vsRegular: g.kind === 'regular' ? null : {
      perRide: pct(g.perRide, regular.perRide),
      perHour: pct(g.perHour, regular.perHour),
      perMile: pct(g.perMile, regular.perMile)
    }
  }));

  // The earliest ride counted, so the page can say how far back "all rides" goes.
  const since = groups.map(g => g.firstDate).filter(Boolean).sort()[0] || null;
  return { groups, both: both.n, since };
}

/**
 * Ride mix: which Uber products pay best, how that moves week to week, and which
 * hours and weekdays pay most.
 *
 * Every figure is grouped from v_uber_ride (011), which is the bulk import left
 * out and nothing else. The rates are divided here from raw sums, each over only
 * the rides that carry its denominator - $/hour over timed rides and their
 * minutes, $/mile over rides with a distance - and come back null rather than 0
 * when no ride had one. Ride counts and how many carried each denominator come
 * back beside every rate, so a figure drawn from four rides can be shown as one.
 *
 * Sums are not rounded before dividing, for the same reason v_daily_cash_flow_raw
 * is not: rounding first shifts every rate drawn from them.
 */
const MIX_SUMS = `
  count(*)::int                                                       as rides,
  coalesce(sum(total_earnings), 0)                                    as earnings,
  coalesce(sum(total_earnings) filter (where trip_minutes is not null), 0) as earnings_timed,
  coalesce(sum(trip_minutes), 0)                                      as minutes,
  count(trip_minutes)::int                                            as rides_timed,
  coalesce(sum(total_earnings) filter (where trip_miles is not null), 0)   as earnings_mileaged,
  coalesce(sum(trip_miles), 0)                                        as miles,
  count(trip_miles)::int                                              as rides_mileaged,
  coalesce(sum(tips), 0)                                              as tips,
  count(*) filter (where has_surge)::int                              as rides_surged`;

// The weekly chart needs enough weeks to be a trend. A month is four points, so
// the window reaches back to at least this many weeks before the range's end,
// and never further than a year.
const TREND_MIN_WEEKS = 12;
const TREND_MAX_WEEKS = 52;

function mixFigures(r) {
  const rate = (num, den) => (Number(den) > 0 ? Number((Number(num) / Number(den)).toFixed(2)) : null);
  const share = (part, whole) => (Number(whole) > 0 ? Number((100 * Number(part) / Number(whole)).toFixed(1)) : null);
  return {
    rides: r.rides,
    earnings: Number(Number(r.earnings).toFixed(2)),
    perRide: rate(r.earnings, r.rides),
    perHour: rate(r.earnings_timed, Number(r.minutes) / 60),
    perMile: rate(r.earnings_mileaged, r.miles),
    // Of the money, not of the rides: a $2 tip on a $60 airport run is a small share.
    tipShare: share(r.tips, r.earnings),
    surgeShare: share(r.rides_surged, r.rides),
    ridesTimed: r.rides_timed,
    ridesMileaged: r.rides_mileaged
  };
}

router.get('/ride-mix', handle(async (req, res) => {
  const { rows: [today] } = await pool.query(`select (now() at time zone $1)::date as d`, [TZ]);
  const from = req.query.from ? requiredDate(req.query.from, 'from') : null;
  const to = req.query.to ? requiredDate(req.query.to, 'to') : today.d;
  if (from && from > to) throw new BadRequest('from must not be after to', 'from');
  const lo = from || '2000-01-01';
  // A month picked mid-month ends on its last day; the trend stops at today, so
  // the weeks still to come are not drawn as weeks with no rides.
  const trendTo = to < today.d ? to : today.d;

  // One row per level and one per ride type. A reserved airport ride is in both
  // the airport and the reservation rows, as on /ride-types; the level rows
  // partition the rides, so they add up to the total.
  const groups = pool.query(
    `with rides as (select * from v_uber_ride where income_date between $1 and $2)
     select 'level' as dim, coalesce(uber_level, '') as key, ${MIX_SUMS}
       from rides group by uber_level
     union all
     select 'ride', kind, ${MIX_SUMS}
       from (select 'regular' as kind, * from rides where is_regular
             union all select 'airport', * from rides where is_airport
             union all select 'reservation', * from rides where is_reservation) k
      group by kind
     union all
     select 'all', '', ${MIX_SUMS} from rides`,
    [lo, to]);

  // Weeks on a generated axis, so a week off is a gap in the line rather than
  // two neighbours drawn as if they were adjacent.
  const trend = pool.query(
    `with bounds as (
       select greatest(
                least(date_trunc('week', coalesce($1::date, (select min(income_date) from v_uber_ride), $2::date)),
                      date_trunc('week', $2::date) - ($3::int - 1) * interval '1 week'),
                date_trunc('week', $2::date) - ($4::int - 1) * interval '1 week')::date as first_week,
              date_trunc('week', $2::date)::date as last_week
     )
     select b.first_week, b.last_week,
            (select coalesce(json_agg(w::date order by w), '[]')
               from generate_series(b.first_week, b.last_week, interval '1 week') w) as weeks,
            (select coalesce(json_agg(t), '[]') from (
               select week_start, coalesce(uber_level, '') as level, ${MIX_SUMS}
                 from v_uber_ride
                where income_date between b.first_week and $2::date
                group by week_start, uber_level) t) as points
       from bounds b`,
    [from, trendTo, TREND_MIN_WEEKS, TREND_MAX_WEEKS]);

  // The hours are over the rides with an hour: off the screen where it printed
  // one, otherwise when the screenshot reached Patforce that same day (012, and
  // approximate - the page says so and counts each). Both exist only since Pixit
  // began sending records, about 2026-09-10. The weekday is read off income_date
  // instead, which every ride has, so it covers the whole history.
  const when = pool.query(
    `with rides as (select * from v_uber_ride where income_date between $1 and $2)
     select 'hour' as dim, local_hour as key, ${MIX_SUMS}
       from rides where local_hour is not null group by local_hour
     union all
     select 'weekday', extract(isodow from income_date)::int, ${MIX_SUMS}
       from rides group by 2`,
    [lo, to]);

  const since = pool.query(
    `select min(income_date) filter (where local_hour is not null) as since,
            count(*) filter (where occurred_at is not null and income_date between $1 and $2)::int as timed,
            count(*) filter (where hour_approx and income_date between $1 and $2)::int as approx,
            count(*) filter (where income_date between $1 and $2)::int as rides
       from v_uber_ride`,
    [lo, to]);

  // On the clock: everything earned on a shift divided by the hours clocked in,
  // waiting and driving to pickups included - what an hour on the road pays,
  // where the per-hour figures above are trip time only. A shift holds every app
  // he worked in it, so this is not Uber alone, and it cannot be split by level:
  // the wait between rides belongs to no one ride. By the shift's weekday. Open
  // shifts and the placeholder have no exact hours and fall out of > 0.
  const clock = pool.query(
    `select extract(isodow from r.shift_date)::int as key,
            count(*)::int                     as shifts,
            sum(r.shift_hours_exact)          as hours,
            sum(r.total_income)               as earnings
       from v_daily_cash_flow_raw r
       join daily_cash_flow d on d.id = r.id
      where r.shift_hours_exact > 0 and not d.is_placeholder
        and r.shift_date between $1 and $2
      group by 1`,
    [lo, to]);

  const [g, t, w, s, c] = await Promise.all([groups, trend, when, since, clock]);
  const clockFigures = rows => {
    const sum = k => rows.reduce((a, r) => a + Number(r[k]), 0);
    const hours = sum('hours');
    return {
      shifts: rows.reduce((a, r) => a + r.shifts, 0),
      hours: Number(hours.toFixed(2)),
      earnings: Number(sum('earnings').toFixed(2)),
      perHour: hours > 0 ? Number((sum('earnings') / hours).toFixed(2)) : null
    };
  };

  const all = g.rows.find(r => r.dim === 'all');
  const levelRows = g.rows.filter(r => r.dim === 'level');
  const noLevel = levelRows.find(r => r.key === '');
  const byKind = Object.fromEntries(g.rows.filter(r => r.dim === 'ride').map(r => [r.key, r]));
  const empty = { rides: 0, earnings: 0, earnings_timed: 0, minutes: 0, rides_timed: 0,
                  earnings_mileaged: 0, miles: 0, rides_mileaged: 0, tips: 0, rides_surged: 0 };

  // Most-driven first, so UberX leads as it does in the level filter. The rides
  // with no level go last: they are a gap in the records, not a product.
  const levels = levelRows.filter(r => r.key !== '')
    .sort((a, b) => b.rides - a.rides || a.key.localeCompare(b.key))
    .map(r => ({ level: r.key, ...mixFigures(r) }));

  const tr = t.rows[0];
  const pointsBy = new Map();
  for (const p of tr.points) {
    if (!pointsBy.has(p.level)) pointsBy.set(p.level, new Map());
    pointsBy.get(p.level).set(String(p.week_start).slice(0, 10), p);
  }
  const weeks = tr.weeks.map(x => String(x).slice(0, 10));
  // Same order as the table, so a level's line sits in the same place as its row.
  // The trend can reach back past the range, so it can hold levels the table does
  // not; those follow, busiest first, and no level stays last.
  const ridesIn = level => [...pointsBy.get(level).values()].reduce((a, p) => a + p.rides, 0);
  const inTable = levels.map(l => l.level).filter(level => pointsBy.has(level));
  const onlyInTrend = [...pointsBy.keys()]
    .filter(level => level !== '' && !inTable.includes(level))
    .sort((a, b) => ridesIn(b) - ridesIn(a) || a.localeCompare(b));
  const series = [...inTable, ...onlyInTrend, ...(pointsBy.has('') ? [''] : [])]
    .map(level => ({
      level: level || null,
      points: weeks.map(week => {
        const p = pointsBy.get(level).get(week);
        if (!p) return { week, rides: 0, perRide: null, perHour: null, ridesTimed: 0 };
        const f = mixFigures(p);
        return { week, rides: f.rides, perRide: f.perRide, perHour: f.perHour, ridesTimed: f.ridesTimed };
      })
    }));

  // Every slot, empty ones included, so the page draws 24 hours and 7 days
  // rather than closing up the hours he never drives.
  const slot = (dim, keys) => keys.map(k => {
    const r = w.rows.find(x => x.dim === dim && x.key === k) || empty;
    return { key: k, ...mixFigures(r) };
  });

  res.json({
    from, to,
    total: mixFigures(all || empty),
    clock: clockFigures(c.rows),
    levels,
    noLevel: mixFigures(noLevel || empty),
    rideTypes: ['regular', 'airport', 'reservation'].map(kind => ({ kind, ...mixFigures(byKind[kind] || empty) })),
    trend: {
      from: String(tr.first_week).slice(0, 10), to: trendTo,
      // So the page can tell a week still running from one the range cut short.
      today: today.d,
      minWeeks: TREND_MIN_WEEKS,
      weeks, series
    },
    when: {
      since: s.rows[0].since,
      rides: s.rows[0].rides,
      timed: s.rows[0].timed,
      // Placed by when the screenshot arrived, not by a time on it.
      approx: s.rows[0].approx,
      timeZone: TZ,
      hours: slot('hour', [...Array(24).keys()]),
      // ISO weekday: 1 is Monday, matching the Monday-start weeks.
      // Each weekday also carries its on-the-clock rate, from that weekday's shifts.
      weekdays: slot('weekday', [1, 2, 3, 4, 5, 6, 7]).map(d => {
        const k = clockFigures(c.rows.filter(r => r.key === d.key));
        return { ...d, shifts: k.shifts, clockHours: k.hours, clockPerHour: k.perHour };
      })
    }
  });
}));

// ---------------------------------------------------------------------------
// The redesigned Report tab (PLAN-patforce-redesign.md, step A2)
// ---------------------------------------------------------------------------
//
// One call returns everything the new report draws, already worked out, so the
// view only formats and draws (the plan's rule: the view never calculates). It
// reuses the figures the page already shows rather than finding new ones:
// periodTotals() for the cards, rideTypeGroups() for airport and reservations,
// the ride-mix sums for the hours. Every comparison is over the same number of
// elapsed days and carries both shift counts, and every missing denominator is
// null, never 0.

const REPORT_PRESETS = ['today', 'this-week', 'last-week', 'this-month', 'all'];
// The same line the page already fades "when you earn most" bars at.
const REPORT_FEW_RIDES = 10;
const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const isoOfUtc = d => d.toISOString().slice(0, 10);
const isoAdd = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return isoOfUtc(d); };
const isoDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const isoMin = (a, b) => (a < b ? a : b);
const isoMax = (a, b) => (a > b ? a : b);
const mondayOf = iso => isoAdd(iso, -((new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7));
const monthStartOf = iso => iso.slice(0, 8) + '01';
const monthEndOf = iso => { const d = new Date(monthStartOf(iso) + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1, 0); return isoOfUtc(d); };
const monthBefore = iso => { const d = new Date(monthStartOf(iso) + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); return isoOfUtc(d); };
const monthName = (iso, year = true) => new Date(iso + 'T00:00:00Z')
  .toLocaleString('en-US', { month: 'long', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const dayName = iso => new Date(iso + 'T00:00:00Z')
  .toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const hourLabel = h => (h % 12 || 12) + (h < 12 ? ' AM' : ' PM');
const reportMoney = n => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Which dates a report covers, and which dates it is compared with.
 *
 * `through` is the last day that can have happened: today, inside the current
 * week or month. The comparison is the period before, cut to the same number of
 * elapsed days - three days into this week is set against the first three days
 * of last week, never all seven. A day is set against the same weekday a week
 * earlier: Monday against Sunday would compare a work day with a day off.
 */
async function reportRange(query, today) {
  const preset = query.preset ? String(query.preset).toLowerCase() : null;
  if (preset && !REPORT_PRESETS.includes(preset)) {
    throw new BadRequest(`preset must be one of ${REPORT_PRESETS.join(', ')}.`, 'preset');
  }
  let grain, start, end, label;
  // Today is a day like any other picked day, so it gets a day's comparison (the
  // same weekday a week before) and a day's seven points.
  if (preset === 'today') {
    grain = 'day';
    start = end = today;
    label = 'Today';
  } else if (preset === 'this-week' || preset === 'last-week') {
    grain = 'week';
    start = mondayOf(today);
    if (preset === 'last-week') start = isoAdd(start, -7);
    end = isoAdd(start, 6);
    label = preset === 'this-week' ? 'This week' : 'Last week';
  } else if (preset === 'this-month') {
    grain = 'month';
    start = monthStartOf(today); end = monthEndOf(today);
    label = 'This month';
  } else if (preset === 'all') {
    grain = 'all';
    const { rows: [r] } = await pool.query(
      `select min(shift_date) as first from v_daily_cash_flow_raw where not is_placeholder`);
    start = r.first || today; end = today;
    label = 'All time';
  } else {
    grain = String(query.grain || '').toLowerCase();
    if (!['day', 'week', 'month'].includes(grain)) {
      throw new BadRequest('Give a preset, or grain (day, week or month) with a date.', 'grain');
    }
    const date = requiredDate(query.date, 'date');
    if (grain === 'day') { start = end = date; label = dayName(date); }
    else if (grain === 'week') { start = mondayOf(date); end = isoAdd(start, 6); label = `Week of ${start}`; }
    else { start = monthStartOf(date); end = monthEndOf(date); label = monthName(date); }
  }

  const through = isoMin(end, today);
  const elapsedDays = through < start ? 0 : isoDiff(start, through) + 1;
  const current = start <= today && today <= end;

  let prior = null;
  if (elapsedDays > 0 && grain !== 'all') {
    if (grain === 'day') {
      prior = { start: isoAdd(start, -7), end: isoAdd(start, -7), label: 'the same weekday a week before' };
    } else if (grain === 'week') {
      const ps = isoAdd(start, -7);
      const word = current ? 'last week' : 'the week before';
      prior = { start: ps, end: isoAdd(ps, elapsedDays - 1),
                label: elapsedDays < 7 ? `the same ${plural(elapsedDays, 'day')} of ${word}` : word };
    } else {
      const ps = monthBefore(start);
      const pe = isoMin(isoAdd(ps, elapsedDays - 1), monthEndOf(ps));
      const word = current ? 'last month' : 'the month before';
      prior = { start: ps, end: pe,
                label: pe === monthEndOf(ps) ? word : `the same ${plural(elapsedDays, 'day')} of ${word}` };
    }
  }

  // The points behind the sparklines: the days of a week, the weeks of a month,
  // the months of all time (the last twelve), and for a single day the seven days
  // up to it, since one point is not a line. Never past `through`.
  const buckets = [];
  if (elapsedDays > 0) {
    if (grain === 'day') {
      for (let i = 6; i >= 0; i--) { const d = isoAdd(start, -i); buckets.push({ from: d, to: d, label: d }); }
    } else if (grain === 'week') {
      for (let d = start; d <= through; d = isoAdd(d, 1)) buckets.push({ from: d, to: d, label: d });
    } else if (grain === 'month') {
      for (let w = mondayOf(start); w <= through; w = isoAdd(w, 7)) {
        buckets.push({ from: isoMax(w, start), to: isoMin(isoAdd(w, 6), through), label: `Week of ${w}` });
      }
    } else {
      let m = monthStartOf(through);
      for (let i = 0; i < 12 && m >= monthStartOf(start); i++, m = monthBefore(m)) {
        buckets.unshift({ from: isoMax(m, start), to: isoMin(monthEndOf(m), through), label: monthName(m) });
      }
    }
  }
  return { preset, grain, label, start, end, through, elapsedDays, prior, buckets };
}

/**
 * Trips, tips and ride types for each of several date ranges, in one query. A
 * record is dated by its shift, as v_income_by_source_day dates it, so these
 * agree with the Deliveries column; only the bulk import is left out.
 */
async function incomeStats(ranges) {
  if (!ranges.length) return [];
  const { rows } = await pool.query(
    `with b as (select * from unnest($1::date[], $2::date[]) with ordinality as b(f, t, n))
     select b.n,
            count(i.id)::int                                                              as trips,
            coalesce(sum(i.total_earnings), 0)                                            as earnings,
            coalesce(sum(i.tips), 0)                                                      as tips,
            count(i.id) filter (where i.source = 'Uber' and not i.is_airport and not i.is_reservation)::int as regular,
            coalesce(sum(i.total_earnings) filter (where i.source = 'Uber' and not i.is_airport and not i.is_reservation), 0) as regular_e,
            count(i.id) filter (where i.source = 'Uber' and i.is_airport)::int           as airport,
            coalesce(sum(i.total_earnings) filter (where i.source = 'Uber' and i.is_airport), 0) as airport_e,
            count(i.id) filter (where i.source = 'Uber' and i.is_reservation)::int       as reservations,
            count(i.id) filter (where i.source = 'Uber' and i.is_reservation and not i.is_airport)::int as reservation_only,
            coalesce(sum(i.total_earnings) filter (where i.source = 'Uber' and i.is_reservation and not i.is_airport), 0) as reservation_only_e,
            count(i.id) filter (where i.source = 'Uber' and i.is_reservation and i.is_airport)::int as both,
            count(i.id) filter (where i.source <> 'Uber')::int                           as other,
            coalesce(sum(i.total_earnings) filter (where i.source <> 'Uber'), 0)          as other_e
       from b
       left join (income_record i left join daily_cash_flow d on d.id = i.daily_cash_flow_id)
              on not coalesce(d.is_placeholder, false)
             and coalesce(d.shift_date, i.income_date) between b.f and b.t
      group by b.n order by b.n`,
    [ranges.map(r => r.from), ranges.map(r => r.to)]);
  return rows;
}

/** Shift money and hours for several ranges: the same sums periodTotals() makes. */
async function shiftStats(ranges) {
  if (!ranges.length) return [];
  const { rows } = await pool.query(
    `with b as (select * from unnest($1::date[], $2::date[]) with ordinality as b(f, t, n))
     select b.n,
            round(coalesce(sum(v.total_income), 0), 2) as income,
            round(coalesce(sum(v.shift_hours), 0), 2)  as shift_hours
       from b
       left join v_daily_cash_flow_raw v
              on not v.is_placeholder and v.shift_date between b.f and b.t
      group by b.n order by b.n`,
    [ranges.map(r => r.from), ranges.map(r => r.to)]);
  return rows;
}

router.get('/report', handle(async (req, res) => {
  const { rows: [{ today }] } = await pool.query(`select (now() at time zone $1)::date as today`, [TZ]);
  const range = await reportRange(req.query, today);
  const { start, through, prior, buckets } = range;
  const live = range.elapsedDays > 0;
  // A period that has not started yet is drawn empty: an empty date range.
  const lo = live ? start : today, hi = live ? through : isoAdd(today, -1);

  const rate = (num, den) => (Number(den) > 0 ? Number((Number(num) / Number(den)).toFixed(2)) : null);
  const money2 = n => Number(Number(n).toFixed(2));

  const [cur, was, [inc, incWas], bucketInc, bucketShift, types, when, expenses] = await Promise.all([
    periodTotals(lo, hi),
    prior ? periodTotals(prior.start, prior.end) : null,
    incomeStats([{ from: lo, to: hi }, ...(prior ? [{ from: prior.start, to: prior.end }] : [])])
      .then(r => [r[0], prior ? r[1] : null]),
    incomeStats(buckets),
    shiftStats(buckets),
    rideTypeGroups(lo, hi),
    pool.query(
      `with rides as (select * from v_uber_ride where income_date between $1 and $2)
       select 'hour' as dim, local_hour as key, ${MIX_SUMS}
         from rides where local_hour is not null group by local_hour
       union all
       select 'weekday', extract(isodow from income_date)::int, ${MIX_SUMS}
         from rides group by 2
       union all
       select 'all', 0, ${MIX_SUMS} from rides where local_hour is not null`,
      [lo, hi]),
    pool.query(
      `select coalesce(type, 'Uncategorised') as type, round(sum(amount), 2) as amount, count(*)::int as count
         from expense_record where expense_date between $1 and $2
        group by 1 order by 2 desc`, [lo, hi])
  ]);

  // Up or down against the comparison, and whether that is good news (more
  // expenses is not). Null when there is nothing fair to compare with.
  const delta = (now, then, goodUp = true) => {
    if (now === null || now === undefined || then === null || then === undefined || Number(then) === 0) return null;
    const pct = Math.round(100 * (Number(now) - Number(then)) / Number(then));
    const dir = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
    return { pct, dir, good: dir === 'flat' ? null : (dir === 'up') === goodUp };
  };
  const daysLine = t => {
    const d = Number(t.days_worked), s = Number(t.shifts_worked);
    const days = plural(d, 'day') + ' worked';
    return s > d ? `${days}  ·  ${s} shifts` : days;
  };

  const kpis = [
    { key: 'income', label: 'Income', value: cur.total_income, format: 'money', sub: daysLine(cur),
      delta: delta(cur.total_income, was && was.total_income) },
    { key: 'expenses', label: 'Expenses', value: cur.total_expenses, format: 'money', sub: null,
      delta: delta(cur.total_expenses, was && was.total_expenses, false) },
    { key: 'net', label: 'Net profit', value: cur.net_profit, format: 'money', sub: null,
      delta: delta(cur.net_profit, was && was.net_profit) },
    { key: 'per_shift_hour', label: 'Per shift hour', value: cur.earnings_per_shift_hour, format: 'money',
      sub: `${Number(cur.shift_hours).toFixed(2)} shift hrs`,
      delta: delta(cur.earnings_per_shift_hour, was && was.earnings_per_shift_hour) },
    { key: 'per_active_hour', label: 'Per active hour', value: cur.earnings_per_active_hour, format: 'money',
      sub: `${Number(cur.active_hours).toFixed(2)} active hrs`,
      delta: delta(cur.earnings_per_active_hour, was && was.earnings_per_active_hour) },
    { key: 'per_mile', label: 'Per mile', value: cur.earnings_per_mile, format: 'money',
      sub: `${Number(cur.shift_miles).toFixed(1)} miles`,
      delta: delta(cur.earnings_per_mile, was && was.earnings_per_mile) }
  ];

  const bucketRate = bucketShift.map(b => rate(b.income, b.shift_hours));
  const heroDelta = delta(cur.earnings_per_shift_hour, was && was.earnings_per_shift_hour);
  const hero = {
    label: 'Per hour on the clock', value: cur.earnings_per_shift_hour, unit: '/hr',
    delta: heroDelta && { ...heroDelta, was: was.earnings_per_shift_hour },
    line: bucketRate
  };

  const strip = [
    { key: 'trips', label: 'Total trips', value: inc.trips, format: 'int' },
    { key: 'hours', label: 'Total hours', value: Number(cur.shift_hours), format: 'hours' },
    { key: 'miles', label: 'Distance', value: Number(cur.shift_miles), format: 'miles' },
    { key: 'net_per_mile', label: 'Profit per mile', value: rate(cur.net_profit, cur.shift_miles), format: 'money' }
  ];

  // When he earns: Uber rides only and trip time only, exactly as the ride mix
  // section's "when you earn most" measures it, so the two never disagree.
  const empty = { rides: 0, earnings: 0, earnings_timed: 0, minutes: 0, rides_timed: 0,
                  earnings_mileaged: 0, miles: 0, rides_mileaged: 0, tips: 0, rides_surged: 0 };
  const slotOf = (dim, key, label) => {
    const f = mixFigures(when.rows.find(r => r.dim === dim && r.key === key) || empty);
    return { key: String(dim === 'weekday' ? WEEKDAY_KEYS[key - 1] : key), label,
             earnings: f.earnings, trips: f.rides, perHour: f.perHour, thin: f.rides < REPORT_FEW_RIDES };
  };
  const hoursSeen = when.rows.filter(r => r.dim === 'hour').map(r => r.key);
  const hourSlots = hoursSeen.length
    ? Array.from({ length: Math.max(...hoursSeen) - Math.min(...hoursSeen) + 1 },
        (_, i) => Math.min(...hoursSeen) + i).map(h => slotOf('hour', h, hourLabel(h)))
    : [];
  const daySlots = [1, 2, 3, 4, 5, 6, 7].map(d => slotOf('weekday', d, WEEKDAY_LABELS[d - 1]));
  const peakOf = slots => {
    const best = (list, k) => list.reduce((a, s) => (s[k] !== null && (a === null || s[k] > a[k]) ? s : a), null);
    const withRides = slots.filter(s => s.trips > 0);
    const e = best(withRides, 'earnings'), t = best(withRides, 'trips'), p = best(slots.filter(s => !s.thin), 'perHour');
    return { earnings: e ? e.key : null, trips: t ? t.key : null, perHour: p ? p.key : null };
  };
  const allTimed = mixFigures(when.rows.find(r => r.dim === 'all') || empty);
  const byEarnings = hourSlots.filter(s => s.trips > 0).sort((a, b) => b.earnings - a.earnings);
  const byHour = {
    note: 'Uber rides with a time on them; per hour is time on the trip.',
    rides: allTimed.rides,
    slots: hourSlots,
    peak: peakOf(hourSlots),
    insight: byEarnings.length ? {
      avgPerHour: allTimed.perHour,
      best: { label: byEarnings[0].label, value: byEarnings[0].earnings },
      next: byEarnings[1] ? { label: byEarnings[1].label, value: byEarnings[1].earnings } : null
    } : null
  };
  const byWeekday = { note: 'Uber rides; per hour is time on the trip.', slots: daySlots, peak: peakOf(daySlots) };

  const share = (n, total) => (total > 0 ? Number((100 * n / total).toFixed(1)) : null);
  const rideTypes = {
    total: inc.trips,
    // A reserved ride to the airport is drawn once, under Airport, so the ring
    // adds up; `both` says how many, for the note under it.
    both: inc.both,
    rows: [
      { key: 'regular', label: 'Regular', trips: inc.regular, share: share(inc.regular, inc.trips), earnings: money2(inc.regular_e) },
      { key: 'airport', label: 'Airport', trips: inc.airport, share: share(inc.airport, inc.trips), earnings: money2(inc.airport_e) },
      { key: 'reservation', label: 'Reservation', trips: inc.reservation_only, share: share(inc.reservation_only, inc.trips), earnings: money2(inc.reservation_only_e) },
      { key: 'other', label: 'Deliveries', trips: inc.other, share: share(inc.other, inc.trips), earnings: money2(inc.other_e) }
    ]
  };

  const perTrip = s => (s ? rate(s.earnings, s.trips) : null);
  const series = key => bucketInc.map((b, i) => ({
    trips: b.trips, per_trip: perTrip(b), per_shift_hour: bucketRate[i], tips: money2(b.tips),
    airport: b.airport, reservations: b.reservations
  })[key]);
  const trend = (key, label, format, now, then) =>
    ({ key, label, format, value: now, delta: delta(now, then), points: series(key) });
  const trends = [
    trend('trips', 'Trip count', 'int', inc.trips, incWas && incWas.trips),
    trend('per_trip', 'Per trip', 'money', perTrip(inc), perTrip(incWas)),
    trend('per_shift_hour', 'Per shift hour', 'money', cur.earnings_per_shift_hour, was && was.earnings_per_shift_hour),
    trend('tips', 'Tips', 'money', money2(inc.tips), incWas && money2(incWas.tips)),
    trend('airport', 'Airport', 'int', inc.airport, incWas && incWas.airport),
    trend('reservations', 'Reservations', 'int', inc.reservations, incWas && incWas.reservations)
  ];

  const group = kind => {
    const g = types.groups.find(x => x.kind === kind);
    return { trips: g.rides, earnings: g.earnings, perTrip: g.perRide, perHour: g.perHour,
             perMile: g.perMile, vsRegular: g.vsRegular };
  };

  // Two sentences written by rule from the numbers above - no AI. Each is left
  // out when its numbers are too thin to carry it.
  const timedSlots = hourSlots.filter(s => !s.thin && s.perHour !== null);
  let whenToWork = null;
  if (timedSlots.length >= 2 && allTimed.perHour !== null) {
    const best = timedSlots.reduce((a, s) => (s.perHour > a.perHour ? s : a));
    whenToWork = {
      title: 'When to work',
      text: `Your best hour on trips was ${best.label}: ${reportMoney(best.perHour)} an hour of trip time, ` +
            `against ${reportMoney(allTimed.perHour)} across all your timed Uber rides.`
    };
  }
  let takeaway = null;
  if (Number(cur.shifts_worked) > 0 || Number(cur.total_income) > 0) {
    const shifts = plural(Number(cur.shifts_worked), 'shift');
    const d = kpis[0].delta;
    takeaway = d && d.dir !== 'flat'
      ? `Income ${d.dir} ${Math.abs(d.pct)}% on ${prior.label}: ${reportMoney(cur.total_income)} from ${shifts}, ` +
        `against ${reportMoney(was.total_income)} from ${plural(Number(was.shifts_worked), 'shift')}.`
      : `${reportMoney(cur.total_income)} from ${shifts}.`;
    if (byHour.insight) takeaway += ` Your best-earning hour was ${byHour.insight.best.label}.`;
  }

  res.json({
    period: { preset: range.preset, grain: range.grain, label: range.label, start: range.start, end: range.end,
              through: live ? through : null, elapsedDays: range.elapsedDays,
              shifts: cur.shifts_worked, days: cur.days_worked },
    prior: prior ? { ...prior, shifts: was.shifts_worked, days: was.days_worked } : null,
    kpis, hero, strip, byHour, byWeekday, rideTypes, trends,
    whenToWork,
    summaries: { reservation: group('reservation'), airport: group('airport') },
    expenses: { total: cur.total_expenses, byType: expenses.rows },
    takeaway
  });
}));

module.exports = router;

// Shared with routes/ingest.js, which accepts the same records over a different
// door: an API key instead of a browser session. Exported rather than copied so
// the two can never disagree about what a valid income record is - a validation
// rule that holds on the form but not on the machine-to-machine path is a rule
// that does not hold.
module.exports.incomeFields = incomeFields;
module.exports.expenseFields = expenseFields;
module.exports.shiftForDate = shiftForDate;
module.exports.shiftForDateOrOpen = shiftForDateOrOpen;
module.exports.shiftForExpense = shiftForExpense;
module.exports.weekForDate = weekForDate;
module.exports.uberProPeriod = uberProPeriod;
module.exports.explain = explain;
module.exports.BadRequest = BadRequest;
module.exports.requiredDate = requiredDate;
module.exports.optionalNumber = optionalNumber;
module.exports.shiftTimes = shiftTimes;
module.exports.reportRange = reportRange;
