/**
 * Machine-to-machine ingestion.
 *
 * Pixit reads a screenshot, works out what was earned, and pushes it here. In
 * Salesforce it pushed straight at the REST API with an OAuth session; the
 * replacement is this, an API key over the same JSON the record screens use.
 *
 * Two things this door has that the Salesforce one did not:
 *
 *   Idempotency. Screenshots get retried, and Salesforce would happily write
 *   the same $12.50 delivery twice. Every pushed record carries an externalId
 *   that is unique in the database, so a retry returns the record that already
 *   exists instead of a second copy of it. Duplicates answer 200, not an error:
 *   a client that gets an error retries, which is the opposite of what a
 *   duplicate should cause.
 *
 *   The same validation as the form. incomeFields and expenseFields come from
 *   routes/records.js rather than being restated, because a rule that holds
 *   when Patrick types it and not when Pixit sends it is not a rule.
 *
 * Auth is INGEST_KEY. If it is unset the whole router answers 503 - off by
 * default rather than open by default.
 */

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fsp = require('fs/promises');
const router = express.Router();

// Where the screenshots land. Local disk on purpose: the nightly pg_dump is
// mirrored to bee and images have no business inflating it.
const SHOT_DIR = process.env.PATFORCE_SHOT_DIR || '/srv/patforce-shots';
const { pool, withTransaction, requireDatabase } = require('../lib/db');
const records = require('./records');

const { incomeFields, expenseFields, shiftForDate, shiftForDateOrOpen, shiftForExpense, weekForDate,
        explain, BadRequest, requiredDate, optionalNumber, shiftTimes } = records;

const MAX_BATCH = 200;

/** Compare digests, not strings: === on secrets leaks their length in timing. */
function keyMatches(given, expected) {
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

router.use((req, res, next) => {
  const expected = process.env.INGEST_KEY;
  if (!expected) {
    return res.status(503).json({
      error: 'Ingestion is not enabled. Set INGEST_KEY in .env to turn it on.'
    });
  }
  const header = req.get('authorization') || '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : req.get('x-ingest-key');
  if (!given || !keyMatches(given, expected)) {
    return res.status(401).json({ error: 'Bad or missing ingest key.' });
  }
  next();
});

// After the key check, deliberately: whether this server has a database is not
// something an unauthenticated caller should be able to probe for.
router.use(requireDatabase);

function handle(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof BadRequest) return res.status(400).json({ error: e.message, field: e.field });
      const friendly = explain(e);
      if (friendly) return res.status(400).json({ error: friendly, constraint: e.constraint });
      console.error('[ingest]', e);
      res.status(500).json({ error: e.message });
    }
  };
}

/** One record, an array of them, or {records:[...]}. All three arrive in practice. */
function asBatch(body) {
  const list = Array.isArray(body) ? body
    : Array.isArray(body?.records) ? body.records
    : body && typeof body === 'object' ? [body]
    : null;
  if (!list) throw new BadRequest('Send a record object, an array of them, or {records: [...]}.');
  if (!list.length) throw new BadRequest('No records to ingest.');
  if (list.length > MAX_BATCH) throw new BadRequest(`At most ${MAX_BATCH} records per request.`);
  return list;
}

function externalId(row) {
  const v = row.externalId ?? row.external_id;
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  if (s.length > 255) throw new BadRequest('externalId is too long (max 255).', 'externalId');
  return s;
}

/**
 * Insert unless this externalId has been seen. The unique constraint is what
 * actually decides - checking first and inserting after would let two pushes
 * that arrive together both pass the check.
 */
async function insertOnce(client, table, fields, extId, shiftId) {
  const cols = Object.keys(fields).concat('daily_cash_flow_id', 'external_id');
  const vals = Object.values(fields).concat(shiftId, extId);
  const { rows } = await client.query(
    `insert into ${table} (${cols.join(', ')})
     values (${cols.map((_, i) => `$${i + 1}`).join(', ')})
     on conflict (external_id) do nothing
     returning id`,
    vals
  );
  if (rows[0]) return { id: rows[0].id, duplicate: false };

  // do nothing fired, so a row with this externalId is already there.
  const existing = await client.query(
    `select id from ${table} where external_id = $1`, [extId]);
  return { id: existing.rows[0].id, duplicate: true };
}

async function ingestBatch(req, { table, view, fieldsOf, dateKey }) {
  const list = asBatch(req.body);
  // What the batch had to do to the shifts, so the caller is told rather than
  // finding out later that a shift appeared or an old one was closed.
  const shiftNotes = [];
  const results = await withTransaction(async (client) => {
    const out = [];
    for (const [i, row] of list.entries()) {
      let fields, extId;
      try {
        fields = fieldsOf(row);
        extId = externalId(row);
      } catch (e) {
        if (e instanceof BadRequest) throw new BadRequest(`record ${i}: ${e.message}`, e.field);
        throw e;
      }
      const date = fields[dateKey];
      // A pushed record links to the shift on its date the same way a typed one
      // does - and, as of the auto-open change, opens one when there is none.
      // Income only: an expense is not evidence that a shift was worked.
      const link = table === 'income_record'
        ? await shiftForDateOrOpen(client, date, fields.occurred_at)
        : { id: await shiftForExpense(client, date) };
      const shiftId = link.id;
      // Joining a finished shift is reported for the same reason opening one is:
      // it is a decision about where the money landed, and the pusher should hear
      // about it rather than find it later on the dashboard.
      if (link.createdShift || link.joinedClosed) shiftNotes.push(link);
      const r = extId
        ? await insertOnce(client, table, fields, extId, shiftId)
        : await (async () => {
            const cols = Object.keys(fields).concat('daily_cash_flow_id');
            const vals = Object.values(fields).concat(shiftId);
            const { rows } = await client.query(
              `insert into ${table} (${cols.join(', ')})
               values (${cols.map((_, n) => `$${n + 1}`).join(', ')}) returning id`, vals);
            return { id: rows[0].id, duplicate: false };
          })();
      out.push(r);
    }
    return out;
  });

  results.shiftNotes = shiftNotes;
  const ids = results.map(r => r.id);
  const { rows } = await pool.query(`select * from ${view} where id = any($1::bigint[])`, [ids]);
  const byId = new Map(rows.map(r => [String(r.id), r]));
  const mapped = results.map(r => ({ ...byId.get(String(r.id)), duplicate: r.duplicate }));
  mapped.shiftNotes = shiftNotes;
  return mapped;
}

// ---------------------------------------------------------------------------

/** Lets Pixit prove the key works before anything is written. */
router.get('/health', handle(async (_req, res) => {
  const { rows } = await pool.query(
    `select (select count(*) from income_record)::int  as income,
            (select count(*) from expense_record)::int as expenses,
            (select max(income_date) from income_record) as latest_income`);
  res.json({ ok: true, backend: 'postgres', ...rows[0] });
}));

router.post('/income', handle(async (req, res) => {
  const out = await ingestBatch(req, {
    table: 'income_record', view: 'v_income_record',
    fieldsOf: incomeFields, dateKey: 'income_date'
  });
  const created = out.filter(r => !r.duplicate).length;
  res.status(created ? 201 : 200).json({
    created, duplicates: out.length - created, records: out,
    ...(out.shiftNotes && out.shiftNotes.length ? { shifts: out.shiftNotes } : {})
  });
}));

router.post('/expenses', handle(async (req, res) => {
  const out = await ingestBatch(req, {
    table: 'expense_record', view: 'expense_record',
    fieldsOf: expenseFields, dateKey: 'expense_date'
  });
  const created = out.filter(r => !r.duplicate).length;
  res.status(created ? 201 : 200).json({ created, duplicates: out.length - created, records: out });
}));

/**
 * DoorDash dash time, which Pixit used to PATCH onto the Daily Cash Flow record
 * directly. It is per-shift rather than per-delivery, so it sets rather than
 * adds - a second push for the same day corrects the first instead of doubling
 * it, which makes retries safe without needing an externalId.
 *
 * Refuses to invent a shift. A day with no shift is a day Patrick did not clock
 * in, and silently creating one produces exactly the kind of empty record the
 * Salesforce history is full of. Pass createShift to say you meant it.
 */
/**
 * What a day already holds. Pixit needs this because the POST above SETS the
 * figure: a client that only knows its own dashes would replace hours recorded
 * elsewhere - by the Salesforce import, or by a dash it never saw - with the
 * smaller number it happens to know. Reading first lets it add instead.
 *
 * Read-only, behind the same key, and answers for a day with no shift rather
 * than 404ing, because "no shift, so no hours" is a real and useful answer.
 */
router.get('/dash-time', handle(async (req, res) => {
  const date = requiredDate(req.query.date, 'date');
  const { rows } = await pool.query(
    `select record_no, doordash_dash_time_hours, doordash_active_time_hours
       from daily_cash_flow
      where shift_date = $1 and not is_placeholder
      order by id limit 1`, [date]);
  const row = rows[0] || null;
  res.json({
    date,
    shift: row ? row.record_no : null,
    hours: row ? Number(row.doordash_dash_time_hours) : 0,
    // null, not 0: a day whose active time was never captured is not a day of
    // zero driving, and a client adding to it must be able to tell the two apart.
    activeHours: row && row.doordash_active_time_hours !== null
      ? Number(row.doordash_active_time_hours) : null
  });
}));

router.post('/dash-time', handle(async (req, res) => {
  const body = req.body || {};
  const date = requiredDate(body.date, 'date');
  const hours = optionalNumber(body.hours, 'hours', { min: 0 });
  if (hours === null) throw new BadRequest('hours is required.', 'hours');
  // DoorDash reports the driving portion separately from the whole logged-on
  // window. Optional: omitting it leaves whatever is stored alone rather than
  // erasing it, so a client that does not know about active time cannot
  // silently discard a figure another one recorded.
  const activeHours = optionalNumber(body.activeHours, 'activeHours', { min: 0 });
  if (activeHours !== null && activeHours > hours) {
    throw new BadRequest('activeHours cannot exceed hours - active time is measured inside the dash.', 'activeHours');
  }

  const result = await withTransaction(async (client) => {
    let shiftId = await shiftForDate(client, date);
    let createdShift = false;
    if (!shiftId) {
      if (!body.createShift) return null;
      const weekId = await weekForDate(client, date);
      const { rows } = await client.query(
        `insert into daily_cash_flow (weekly_cash_flow_id, shift_date, doordash_dash_time_hours, doordash_active_time_hours)
         values ($1, $2, $3, $4) returning id`, [weekId, date, hours, activeHours]);
      shiftId = rows[0].id;
      createdShift = true;
    } else {
      await client.query(
        `update daily_cash_flow
            set doordash_dash_time_hours = $1,
                doordash_active_time_hours = coalesce($2, doordash_active_time_hours)
          where id = $3`, [hours, activeHours, shiftId]);
    }
    return { shiftId, createdShift };
  });

  if (!result) {
    return res.status(404).json({
      error: `No shift on ${date}. Send createShift: true to record one anyway.`,
      field: 'date'
    });
  }
  const { rows } = await pool.query('select * from v_daily_cash_flow where id = $1', [result.shiftId]);
  res.status(result.createdShift ? 201 : 200).json({ ...rows[0], createdShift: result.createdShift });
}));

/**
 * Records that look like the one about to be pushed.
 *
 * externalId stops the same *push* being written twice, but not the same trip
 * being uploaded twice — a second screenshot of it is a different image with a
 * different extraction id, and lands as a second record. It also does not help
 * with the common Uber Eats case, where the tip only appears a day later and the
 * driver screenshots the same delivery again to capture it.
 *
 * Deliberately one rule, not a scoring function: same day, same base pay to the
 * cent. Specific enough to be worth showing, simple enough to explain, and the
 * caller decides what it means.
 *
 * `source` narrows it further but Pixit does not send it, on purpose: the platform
 * is the least reliable field on a screenshot, and filtering by it meant a reading
 * that got the platform wrong was exactly the reading that found no match.
 */
router.get('/income/similar', handle(async (req, res) => {
  const date = requiredDate(req.query.date, 'date');
  const amount = optionalNumber(req.query.amount, 'amount', { min: 0 });
  if (amount === null) throw new BadRequest('amount is required.', 'amount');
  const source = req.query.source ? String(req.query.source) : null;

  const { rows } = await pool.query(
    `select record_no, external_id, income_date, source, store, amount, tips,
            surge_bonus, total_earnings, miles_driven, created_at
       from income_record
      where income_date = $1
        and ($2::text is null or source = $2)
        and abs(amount - $3::numeric) < 0.005
      order by created_at asc
      limit 10`,
    [date, source, amount]);

  res.json({ matches: rows, rule: source
    ? 'same day, same source, base pay within a cent'
    : 'same day, base pay within a cent' });
}));

/**
 * Correct a record from its screenshot.
 *
 * The rest of this door is insert-once on purpose: a retried push must not write
 * a second copy. But that also meant a record read wrong could never be put right
 * from the screenshot it came from, only retyped by hand. This is the one way in
 * that edits, and it is deliberately narrow — it addresses a record by the
 * externalId Pixit already knows, validates through the same incomeFields as the
 * form, and touches nothing else.
 *
 * A changed date moves the record to another day, so the shift link is redone the
 * same way the insert does it rather than left pointing at the old shift.
 */
router.patch('/income/by-external/:externalId', handle(async (req, res) => {
  const extId = String(req.params.externalId || '').trim();
  if (!extId) throw new BadRequest('externalId is required.');
  const f = incomeFields(req.body || {});

  const updated = await withTransaction(async (client) => {
    const { rows: before } = await client.query(
      'select id, income_date, daily_cash_flow_id from income_record where external_id = $1 for update',
      [extId]);
    if (!before.length) return null;

    const cols = Object.keys(f);
    const vals = Object.values(f);
    // Dates come back from pg as Date objects; compare as ISO days, not as objects.
    const sameDay = String(before[0].income_date).slice(0, 10) === String(f.income_date).slice(0, 10);
    if (!sameDay) {
      const link = await shiftForDateOrOpen(client, f.income_date, f.occurred_at);
      cols.push('daily_cash_flow_id');
      vals.push(link.id);
    }

    await client.query(
      `update income_record set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}
        where id = $1`,
      [before[0].id, ...vals]);
    return { id: before[0].id, relinked: !sameDay };
  });

  if (!updated) return res.status(404).json({ error: 'No record with that externalId.' });
  const { rows } = await pool.query('select * from v_income_record where id = $1', [updated.id]);
  res.json({ updated: true, relinked: updated.relinked, record: rows[0] });
}));

// ---------------------------------------------------------------------------
// gig-ledger: a mirror, not a stream of screenshots.
//
// From 2026-12-01 Patrick records his driving in gig-ledger, and gig-ledger
// copies his own shifts, trips and expenses here once a day. For the days it
// covers, gig-ledger is the truth: its shifts carry the clock times he tapped on
// the phone, so a trip goes on the shift gig-ledger put it on, not on one the
// rules above would work out. And because a trip can be edited or deleted there
// after it was sent, every door here is create-or-update and there is a delete.
//
// Two fences keep this from reaching anything else:
//   * every external id must start with gig-ledger-, so Pixit's pixit-… records,
//     typed-in records and the Salesforce history can't be changed or deleted
//     through these doors;
//   * a shift update never touches DoorDash dash or active time, which gig-ledger
//     does not track and Patforce still does.
// ---------------------------------------------------------------------------

const GL_PREFIX = 'gig-ledger-';

function glId(raw, field = 'externalId') {
  const s = String(raw ?? '').trim();
  if (!s.startsWith(GL_PREFIX)) throw new BadRequest(`${field} must start with ${GL_PREFIX}`, field);
  if (s.length > 255) throw new BadRequest(`${field} is too long (max 255).`, field);
  return s;
}

/** The shift gig-ledger already sent, or a 400: a trip must never land on a guess. */
async function shiftByExternal(client, raw) {
  const ext = glId(raw, 'shiftExternalId');
  const { rows } = await client.query('select id from daily_cash_flow where external_id = $1', [ext]);
  if (!rows[0]) throw new BadRequest(`No shift with shiftExternalId ${ext}. Send the shift first.`, 'shiftExternalId');
  return rows[0].id;
}

/**
 * Insert, or update the row that already has this external id. Done in one
 * statement so two sends that arrive together cannot both insert. `created`
 * comes from xmax, which is 0 only on a freshly inserted row.
 */
async function upsertByExternal(client, table, ext, cols) {
  const keys = Object.keys(cols);
  const { rows } = await client.query(
    `insert into ${table} (${keys.join(', ')}, external_id)
     values (${keys.map((_, i) => `$${i + 1}`).join(', ')}, $${keys.length + 1})
     on conflict (external_id) do update set ${keys.map(k => `${k} = excluded.${k}`).join(', ')}
     returning id, (xmax = 0) as created`,
    [...Object.values(cols), ext]);
  return rows[0];
}

/** One shift may be open at a time (001_tables.sql). Say which one is in the way. */
async function openShiftClash(e) {
  if (e.constraint !== 'daily_cash_flow_one_open_shift') return null;
  const { rows } = await pool.query(
    `select record_no, external_id from daily_cash_flow
      where clock_in is not null and clock_out is null limit 1`);
  return rows[0] || null;
}

router.put('/shifts/by-external/:externalId', handle(async (req, res) => {
  const ext = glId(req.params.externalId);
  const body = req.body || {};
  const shiftDate = requiredDate(body.shiftDate, 'shiftDate');
  const times = shiftTimes(body);
  const miles = optionalNumber(body.totalShiftMiles, 'totalShiftMiles', { min: 0 }) ?? 0;

  let saved;
  try {
    saved = await withTransaction(async (client) => {
      const weekId = await weekForDate(client, shiftDate);
      // Dash and active time are left out of the column list on purpose, so an
      // update keeps them and an insert takes the column default.
      return upsertByExternal(client, 'daily_cash_flow', ext, {
        weekly_cash_flow_id: weekId, shift_date: shiftDate,
        clock_in: times.clock_in, clock_out: times.clock_out, total_shift_miles: miles
      });
    });
  } catch (e) {
    const open = await openShiftClash(e);
    if (open) {
      return res.status(409).json({
        error: `Another shift is already open (${open.record_no}). Close it before sending an open one.`,
        openShift: open.record_no, openShiftExternalId: open.external_id
      });
    }
    throw e;
  }

  const { rows } = await pool.query('select * from v_daily_cash_flow where id = $1', [saved.id]);
  res.status(saved.created ? 201 : 200).json({ created: saved.created, shift: rows[0] });
}));

router.put('/income/by-external/:externalId', handle(async (req, res) => {
  const ext = glId(req.params.externalId);
  const body = req.body || {};
  const f = incomeFields(body);

  const saved = await withTransaction(async (client) => {
    let shiftId;
    if (body.shiftExternalId !== undefined && body.shiftExternalId !== null && body.shiftExternalId !== '') {
      shiftId = await shiftByExternal(client, body.shiftExternalId);
    } else {
      // No shift from gig-ledger (it always sends one, but the door shouldn't
      // depend on that). Keep the link a resend already has unless the date moved,
      // the same as the PATCH above; otherwise place it the way a push is placed.
      const { rows: before } = await client.query(
        'select income_date::text as d, daily_cash_flow_id from income_record where external_id = $1', [ext]);
      shiftId = before[0] && before[0].d === String(f.income_date).slice(0, 10)
        ? before[0].daily_cash_flow_id
        : (await shiftForDateOrOpen(client, f.income_date, f.occurred_at)).id;
    }
    return upsertByExternal(client, 'income_record', ext, { ...f, daily_cash_flow_id: shiftId });
  });

  const { rows } = await pool.query('select * from v_income_record where id = $1', [saved.id]);
  res.status(saved.created ? 201 : 200).json({ created: saved.created, record: rows[0] });
}));

router.put('/expenses/by-external/:externalId', handle(async (req, res) => {
  const ext = glId(req.params.externalId);
  const body = req.body || {};
  const f = expenseFields(body);

  const saved = await withTransaction(async (client) => {
    const shiftId = body.shiftExternalId !== undefined && body.shiftExternalId !== null && body.shiftExternalId !== ''
      ? await shiftByExternal(client, body.shiftExternalId)
      : await shiftForExpense(client, f.expense_date);
    return upsertByExternal(client, 'expense_record', ext, { ...f, daily_cash_flow_id: shiftId });
  });

  const { rows } = await pool.query('select * from expense_record where id = $1', [saved.id]);
  res.status(saved.created ? 201 : 200).json({ created: saved.created, record: rows[0] });
}));

router.delete('/income/by-external/:externalId', handle(async (req, res) => {
  const ext = glId(req.params.externalId);
  const { rows } = await pool.query(
    'delete from income_record where external_id = $1 returning record_no', [ext]);
  if (!rows[0]) return res.status(404).json({ error: 'No record with that externalId.' });
  res.json({ deleted: rows[0].record_no });
}));

router.delete('/expenses/by-external/:externalId', handle(async (req, res) => {
  const ext = glId(req.params.externalId);
  const { rows } = await pool.query(
    'delete from expense_record where external_id = $1 returning record_no', [ext]);
  if (!rows[0]) return res.status(404).json({ error: 'No record with that externalId.' });
  res.json({ deleted: rows[0].record_no });
}));

/**
 * A shift goes only once it is empty. The record screens' delete unlinks a
 * shift's income and keeps it; here that would leave gig-ledger's trips sitting
 * on no shift, so the sender is told to move or delete them first.
 */
router.delete('/shifts/by-external/:externalId', handle(async (req, res) => {
  const ext = glId(req.params.externalId);
  const result = await withTransaction(async (client) => {
    const { rows: [shift] } = await client.query(
      `select id, record_no,
              doordash_dash_time_hours > 0 or doordash_active_time_hours is not null as has_dash
         from daily_cash_flow where external_id = $1 for update`, [ext]);
    if (!shift) return { status: 404 };
    const { rows: [n] } = await client.query(
      `select (select count(*)::int from income_record where daily_cash_flow_id = $1) as income,
              (select count(*)::int from expense_record where daily_cash_flow_id = $1) as expenses`, [shift.id]);
    if (n.income || n.expenses) return { status: 409, shift, n };
    // Dash time is Patforce's own record, not gig-ledger's to throw away.
    if (shift.has_dash) return { status: 409, shift, dash: true };
    await client.query('delete from daily_cash_flow where id = $1', [shift.id]);
    return { status: 200, shift };
  });
  if (result.status === 404) return res.status(404).json({ error: 'No shift with that externalId.' });
  if (result.status === 409 && result.dash) {
    return res.status(409).json({
      error: `${result.shift.record_no} has DoorDash dash time recorded in Patforce. Move or clear it there first.`,
      dashTime: true
    });
  }
  if (result.status === 409) {
    return res.status(409).json({
      error: `${result.shift.record_no} still has ${result.n.income} income and ${result.n.expenses} expense records on it.`,
      income: result.n.income, expenses: result.n.expenses
    });
  }
  res.json({ deleted: result.shift.record_no });
}));

/**
 * What gig-ledger has already sent, so it can tell what it deleted on its side.
 * Ids only. `from` limits each list by the record's own date.
 */
router.get('/external', handle(async (req, res) => {
  const prefix = glId(req.query.prefix, 'prefix');
  const from = req.query.from ? requiredDate(req.query.from, 'from') : null;
  // left() rather than LIKE, so nothing in the prefix acts as a wildcard.
  const list = async (table, dateCol) => (await pool.query(
    `select external_id from ${table}
      where left(external_id, length($1)) = $1
        and ($2::date is null or ${dateCol} >= $2::date)
      order by external_id`, [prefix, from])).rows.map(r => r.external_id);
  res.json({
    shifts: await list('daily_cash_flow', 'shift_date'),
    income: await list('income_record', 'income_date'),
    expenses: await list('expense_record', 'expense_date')
  });
}));

// ---------------------------------------------------------------------------
// The screenshot a record was read from.
//
// Patforce keeps its own copy rather than linking back to Pixit. They share a
// machine today, but they have already lived on different ones this year, and a
// record whose evidence disappears when another app moves is not evidence. The
// file is named by the extraction id, which is already inside every pushed
// record's external_id (`pixit-<extraction id>-<row>`), so no column is needed
// to tie the two together.
//
// Raw bytes rather than base64 in JSON: express.json() only claims
// application/json, so an image/jpeg body reaches this route untouched.
router.post('/screenshot/:extractionId',
  express.raw({ type: 'image/jpeg', limit: '6mb' }),
  handle(async (req, res) => {
    const id = String(req.params.extractionId || '').replace(/^pixit-/, '').replace(/-\d+$/, '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequest('extractionId must be a UUID.');
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new BadRequest('Send the image as a raw image/jpeg body.');
    }
    // A JPEG starts FFD8FF. Checking it keeps the folder to what it claims to hold.
    if (!(req.body[0] === 0xff && req.body[1] === 0xd8 && req.body[2] === 0xff)) {
      throw new BadRequest('That is not a JPEG.');
    }

    await fsp.mkdir(SHOT_DIR, { recursive: true });
    const file = path.join(SHOT_DIR, `${id}.jpg`);
    let replaced = false;
    try { await fsp.access(file); replaced = true; } catch {}
    // Written beside and renamed, so a half-written file is never served.
    const tmp = `${file}.part`;
    await fsp.writeFile(tmp, req.body, { mode: 0o600 });
    await fsp.rename(tmp, file);

    res.status(replaced ? 200 : 201).json({ ok: true, extractionId: id, bytes: req.body.length, replaced });
  }));

module.exports = router;
