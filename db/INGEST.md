# Pushing records into Patforce from Pixit

Pixit reads a screenshot, works out what was earned, and pushes it. Today it
pushes into Salesforce. This is what it pushes into instead.

## Turning it on

Add a key to `.env` on whichever machine runs the dashboard:

    INGEST_KEY=<a long random string>

Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
Until that line exists, every ingest request answers **503** — off by default,
not open by default.

Then check it from wherever Pixit runs:

    curl -H "Authorization: Bearer $INGEST_KEY" https://<host>/api/ingest/health

Answers `{"ok":true,"backend":"postgres","income":1586,...}`. Nothing is
written, so this is safe to call as often as you like.

## What changes on the Pixit side

Three things, and the body stays as it is:

| | Salesforce | Here |
|---|---|---|
| URL | `.../services/data/vXX.X/sobjects/Income_Record__c` | `https://<host>/api/ingest/income` |
| Auth | OAuth session | `Authorization: Bearer <INGEST_KEY>` |
| Fields | `Amount__c`, `Tips__c`, … | `amount`, `tips`, … (below) |

## POST /api/ingest/income

Send one record, an array of them, or `{"records": [...]}`. Up to 200 at once.

```json
{
  "externalId": "pixit-shot-8842",
  "incomeDate": "2026-09-08",
  "source": "Doordash",
  "store": "McDonald's",
  "amount": 7.25,
  "tips": 3.50,
  "surgeBonus": 0,
  "milesDriven": 4.2,
  "totalMiles": 6.8,
  "timeTakenMinutes": 18,
  "notes": "left at door"
}
```

Required: `incomeDate`, `source` (`Uber`, `Uber Eats`, `Doordash`, `other`) and
`amount`. `amount` may be `0` — a cancellation can pay nothing and still tip.
`uberLevel` only goes on an Uber or Uber Eats record. Times are **minutes**,
whatever Salesforce's field label said.

The old field names map straight across: `Amount__c` → `amount`,
`Surge_Bonus__c` → `surgeBonus`, `Tips__c` → `tips`, `Store__c` → `store`,
`Notes__c` → `notes`, `Miles_Driven__c` → `milesDriven`,
`Time_Taken__c` → `timeTakenMinutes`.

### externalId is the important one

Give every pushed record a **stable id of Pixit's own** — the extraction id, the
screenshot hash, anything that will be the same if the push is retried. It is
unique in the database, so:

* a retried push returns the record that already exists, and writes nothing;
* a duplicate answers **200**, not an error, so a client that retries on error
  does not retry forever;
* two genuinely identical $7.25 orders on the same day are still two records,
  because the id is what differs, not the contents.

Salesforce had none of this, which is why a timeout could double an evening's
income and nothing would notice.

Leave `externalId` out and every push is a new record, exactly as typing one in
would be.

The reply says what happened:

```json
{ "created": 1, "duplicates": 0, "records": [ { "id": 1587, "record_no": "INC-1587", ... } ] }
```

Each record carries `duplicate: true|false`. A batch is all-or-nothing: one bad
record rejects the whole request with `record 3: amount is required`, and
nothing in it is written.

Records link themselves to that day's shift the same way a typed one does, and
**open one when there is none**. A whole dash pushed at once opens a single
shift, not one per delivery.

A clock-in is only invented for today, where `now` is a true statement about
when the shift began. A record for any other date gets a shift with no times
at all: it exists, the record links to it, the week rolls it up, and nothing
claims to know hours nobody recorded.

The schema permits one open shift, so opening today's closes anything left
open on an earlier day, at its own clock-in and therefore at zero hours. The
reply says so in `shifts` when it happens.

## POST /api/ingest/expenses

Same shape and the same `externalId` behaviour.

```json
{ "externalId": "pixit-charge-91", "expenseDate": "2026-09-08",
  "amount": 14.20, "type": "Charging", "store": "EVgo" }
```

`type` is one of Food, Charging, Toll, Tires, Maintenance, Other.

## POST /api/ingest/dash-time

Replaces the PATCH onto `Doordash_Dash_Time__c`.

```json
{ "date": "2026-09-08", "hours": 3.25 }
```

It **sets** rather than adds, so pushing it again corrects the day instead of
doubling it — retries are safe here without an `externalId`.

A day with no shift answers **404** rather than creating an empty one; the
Salesforce history is full of shift records that exist only because something
needed somewhere to write. Send `"createShift": true` when you mean it.

## Errors

| Status | Meaning |
|---|---|
| 200 | accepted, everything in it was already there |
| 201 | created |
| 400 | validation — `error` says what and `field` says where |
| 401 | bad or missing key |
| 404 | dash time for a day with no shift |
| 503 | `INGEST_KEY` is not set |

Validation is the same code the record screens use, so a rule that holds when
Patrick types a record holds when Pixit sends one.

## gig-ledger: shifts, trips and expenses as a mirror

Added 2026-12-01. Patrick now records his driving in gig-ledger, which copies
his own shifts, trips and expenses here once a day (`scripts/sync-patforce.js`
in the gig-ledger repo, run by a timer on boss). For the days it covers,
gig-ledger is the truth: trips go on the shift gig-ledger says, and a trip
edited or deleted there is updated or deleted here. Same key as Pixit.

Needs migration `db/014_shift_external_id.sql` (adds `daily_cash_flow.external_id`).

Every id must start with `gig-ledger-` (`gig-ledger-shift-<id>`,
`gig-ledger-trip-<id>`, `gig-ledger-expense-<id>`). Anything else is a 400, so
these doors can't change or delete Pixit's records, typed-in records or the
Salesforce history.

| Door | Does |
|---|---|
| `PUT /api/ingest/shifts/by-external/:id` | Create or update a shift: `shiftDate`, `clockIn`, `clockOut` (null = open), `totalShiftMiles`. Never touches dash or active time. |
| `PUT /api/ingest/income/by-external/:id` | Create or update a trip. Same body as `POST /income`, plus `shiftExternalId`. |
| `PUT /api/ingest/expenses/by-external/:id` | Create or update an expense. Same body as `POST /expenses`, plus `shiftExternalId`. |
| `DELETE /api/ingest/{income,expenses,shifts}/by-external/:id` | Delete. 404 if missing. |
| `GET /api/ingest/external?prefix=gig-ledger-&from=YYYY-MM-DD` | The ids already sent, as `{shifts, income, expenses}`, dated on or after `from`. |

Answers: 201 created, 200 updated (`{created, record}` or `{created, shift}`).

- **`shiftExternalId`** puts the record on that shift and skips the shift
  rules (`shiftForDateOrOpen`, `shiftForExpense`). A shift that was never sent
  is a 400, and nothing is written. Without it, the usual rules apply.
- **A field left out keeps its stored value** (`occurredAt`, `isAirport`,
  `isReservation`, `uberPoints`, as with the PATCH). To clear one, send null or
  false.
- **One open shift** (`daily_cash_flow_one_open_shift`): sending an open shift
  while another is open answers 409 with `openShift` and `openShiftExternalId`.
- **A shift with records on it is not deleted** (409 with the counts). Delete
  or move its trips and expenses first. A shift holding DoorDash dash or active
  time is not deleted either (409, `dashTime: true`); that time is Patforce's own.
- **An open gig-ledger shift is never closed by Patforce.** A record pushed the old
  way for today, while it is open, gets an untimed shift of its own.

Tested by `test/ingest-gig-ledger.test.js` (`npm run test:ingest-gl`, scratch
database with no open shift).
