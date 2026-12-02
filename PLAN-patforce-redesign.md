# Patforce redesign: plan

- **Repository:** https://github.com/phewitt036/patrick-dashboard (public)
- **Branch:** `patforce-redesign`
- **Status note:** `notes/patforce-redesign.md` in the private `handoffs` repo
- **Written:** 2026-12-02 by Claude (Opus) with Patrick; revised the same day after Patrick
  approved the mockup

## Goal

Make all of Patforce look like the approved mockup, `design/mockup-report.webp`. **Patrick has
approved it as the visual direction**, including the white Tesla Model Y with black rims in the
big earnings card. Its numbers are illustrative. **Every real number comes from Patforce's
existing data and calculations.** The look changes; the maths does not.

The look:
- an indigo-to-violet gradient header
- white rounded cards on a pale lavender background, with soft shadows
- a coloured icon tile on every number card
- pill-shaped period chips
- one big gradient earnings card with the car and a soft line drawn across it
- violet bar charts with the best bar labelled
- a ride type ring
- small trend cards with sparklines and "vs. prior" lines
- a takeaway line at the bottom

## Who does what

| Who | Does | Gets work in by |
| --- | --- | --- |
| **ChatGPT** | visual designs and graphic assets (the car, icons, any illustration); answers design questions | Patrick hands assets to Codex (attached to its task) or to Claude, who commits them |
| **Codex** | front-end implementation: CSS, page markup, the new report's view code | pull requests **into `patforce-redesign`** |
| **Claude Code** | the numbers (API), keeping existing behaviour working, wiring, tests, reviewing and merging Codex's pull requests into the branch | commits on `patforce-redesign` |
| **Patrick** | approves; the only one who merges to `main` or deploys | |

**No agent merges into `main` or deploys without Patrick's approval.** Pushing `main` deploys
the live site (Vercel), and boss is updated by hand from `main`.

## Rules for every agent

1. **The repo is public.** No real income figures, screenshots of real data, exports, `.env` or
   keys in any commit, file, comment or pull request. Fake numbers in mockups, fixtures and
   galleries are fine.
2. **Stay in your own files** (the table below). To change someone else's file, write the ask in
   the handoffs note.
3. **The view never calculates.** Front-end code formats what the API gives it (money, percents,
   "—" for null) and draws it. It doesn't add, divide or compare money itself. A number the
   design needs that the API lacks is an ask for Claude in the handoffs note.
4. **Light theme only.**
5. **No build step, no framework, no new npm packages.** Plain HTML, CSS and JS.
6. **Every image is served from the repo** (`public/patforce/img/`): the page's security policy
   blocks images from anywhere else. Prefer SVG. Bitmaps are WebP with a transparent
   background, under 250 KB.
7. **Keep what works:** everything in "Must be preserved" below. This is a re-skin plus new
   report sections, not a rewrite. The phone layout (under 640px) matters most, because Patrick
   uses Patforce on a Pixel.
8. Comments say *why*, in plain words, like the existing ones.

## File ownership

| File | Owner |
| --- | --- |
| `public/patforce/theme.css` | Codex: tokens and shared `pf-` components |
| `public/patforce/records.css` | Codex: records page styles |
| `public/patforce/dashboard.css` | Codex: dashboard (`/`) styles |
| `public/patforce/report-view.js` (new) | Codex: draws the new report sections from the API's data |
| `public/patforce/img/*` (new) | Codex commits ChatGPT's assets (or Claude, if Patrick hands them to Claude) |
| `design/gallery.html`, `design/*` | Codex: static pages with fake data, for review |
| Static markup in `public/records.html` and `public/dashboard.html` (`<head>` links, `<header>`, `<main>`, dialogs) | Codex |
| The `<script>` in `public/records.html` and `public/dashboard.html` | Claude: all existing behaviour, plus calling `report-view.js` |
| `routes/*`, `server.js`, `db/*`, `test/*` | Claude |
| `design/fixtures/report.json` | Claude: fake data in the exact API shape, for Codex to build against |
| `PLAN-patforce-redesign.md` | Claude |

Out of scope: `public/login.html` and `public/setup.html` (shared with Patrick's command centre),
and the app icon (STOP AND ASK).

## Design tokens (`theme.css`)

Both sides use these names. Codex may tune the values to match the mockup, but keeps the names.

```css
:root {
  --pf-bg:        #f5f4fd;  /* page: pale lavender */
  --pf-surface:   #ffffff;  /* cards and panels */
  --pf-surface-2: #f8f7fe;  /* insets, table stripes */
  --pf-border:    #e9e7f7;
  --pf-text:      #1c1940;
  --pf-muted:     #6b6a86;
  --pf-dim:       #a3a2b8;
  --pf-violet:    #5b4ff0;  /* primary: selected chips, bars, links */
  --pf-violet-2:  #8b7cf6;  /* lighter bars, sparklines */
  --pf-violet-lo: #eeecfd;  /* tints, faded bars */
  --pf-grad:      linear-gradient(135deg, #3b2fd1 0%, #5b4ff0 55%, #7c5cff 100%); /* header, hero */
  --pf-up:        #16a34a;  /* positive delta */
  --pf-down:      #dc2626;  /* negative delta */
  --pf-radius:    16px;     /* cards */
  --pf-radius-lg: 20px;     /* panels, hero */
  --pf-shadow:    0 4px 16px rgba(76, 61, 214, 0.08);
  --pf-font:      system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  --pf-mono:      ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
```

The existing tone classes (`t-indigo t-rose t-green t-violet t-amber t-teal`) stay and colour
icon tiles. The source colours (Uber blue, Uber Eats orange, DoorDash green) stay as they are.

## Class names (shared)

New classes start with `pf-`. Codex's CSS styles them; Codex's `report-view.js` and Claude's
script both use them.

| Class | What it is |
| --- | --- |
| `pf-head` | gradient page header: title, "Saved …" sub-line, action icons (share = Save as image) |
| `pf-tabs`, `pf-tab` | tab row; selected tab has `aria-selected="true"` |
| `pf-range` | date dropdown bar ("Nov 30 (Mon) – Dec 6 (Sun)" with a chevron) |
| `pf-chips`, `pf-chip` | period chips; selected has `aria-pressed="true"` |
| `pf-panel`, `pf-panel-h` | white section box; title row (icon, title, sub-line, toggle on the right) |
| `pf-kpis`, `pf-kpi` | number cards: `pf-ico`, `pf-k` (label), `pf-v` (value), `pf-s` (sub-line), `pf-delta` + `up`/`down`/`flat` |
| `pf-hero` | big gradient card: `pf-hero-k`, `pf-hero-v`, `pf-hero-unit`, `pf-delta`, `svg.pf-hero-line`, `img.pf-hero-car` |
| `pf-strip`, `pf-strip-item` | four small stats under the hero |
| `pf-seg` | segmented toggle (buttons with `aria-pressed`) |
| `pf-bars`, `pf-bar`, `pf-bar-peak`, `pf-peak-tag`, `pf-axis` | bar chart; `faded` on a bar drawn from too few rides |
| `pf-insight` | slim line under a chart |
| `pf-donut`, `pf-donut-legend` | ride type ring and its rows |
| `pf-trends`, `pf-trend`, `svg.pf-spark` | small trend cards |
| `pf-callout` | "When to work" and "Overall takeaway" boxes |
| `pf-mini` | two-column summary (reservations, airport) |
| `pf-btn`, `pf-btn-primary`, `pf-btn-ghost` | buttons |
| `pf-table` | record tables on the other tabs |

## The report's data (what Claude's API gives Codex's view)

`GET /api/records/report?preset=this-week|last-week|this-month|all` or
`?grain=day|week|month&date=YYYY-MM-DD`. A fake copy in exactly this shape lives at
`design/fixtures/report.json`. Every number is computed on the server from Patforce's data;
`null` means "can't be worked out" and is drawn as "—", never as $0.00.

```jsonc
{
  "period": { "preset": "this-week", "grain": "week", "label": "This week",
              "start": "2026-11-30", "end": "2026-12-06", "elapsedDays": 3, "shifts": 2 },
  "prior":  { "label": "same 3 days last week", "start": "2026-11-23", "end": "2026-11-25", "shifts": 3 },
  "kpis": [   // always these six, in this order (today's six cards)
    { "key": "income",          "label": "Income",          "value": 238.63, "format": "money", "sub": "3 days worked", "delta": { "pct": 12, "dir": "up" } },
    { "key": "expenses",        "label": "Expenses",        "value": 0,      "format": "money", "sub": null,            "delta": null },
    { "key": "net",             "label": "Net profit",      "value": 238.63, "format": "money", "sub": null,            "delta": { "pct": 12, "dir": "up" } },
    { "key": "per_shift_hour",  "label": "Per shift hour",  "value": 37.17,  "format": "money", "sub": "6.43 shift hrs", "delta": { "pct": 8, "dir": "up" } },
    { "key": "per_active_hour", "label": "Per active hour", "value": null,   "format": "money", "sub": "— active hrs",  "delta": null },
    { "key": "per_mile",        "label": "Per mile",        "value": 1.73,   "format": "money", "sub": "138.3 miles",   "delta": null }
  ],
  "hero":   { "label": "Per hour on the clock", "value": 37.17, "unit": "/hr",
              "delta": { "pct": 8, "dir": "up", "was": 34.41 }, "line": [31.2, 35.0, 37.17] },
  "strip":  [ { "key": "trips", "label": "Total trips", "value": 41, "format": "int" },
              { "key": "hours", "label": "Total hours", "value": 6.43, "format": "hours" },
              { "key": "miles", "label": "Distance", "value": 138.3, "format": "miles" },
              { "key": "net_per_mile", "label": "Profit per mile", "value": 1.73, "format": "money" } ],
  "byHour":    { "slots": [ { "key": 17, "label": "5 PM", "earnings": 52.36, "trips": 4, "perHour": 41.2, "thin": false } ],
                 "peak": { "earnings": "17", "trips": "17", "perHour": "16" },
                 "insight": { "avgPerHour": 37.15, "best": { "label": "5 PM", "value": 52.36 }, "next": { "label": "4 PM", "value": 41.53 } } },
  "byWeekday": { "slots": [ { "key": "mon", "label": "Mon", "earnings": 120.4, "trips": 12, "perHour": 35.1, "thin": false } ],
                 "peak": { "earnings": "mon", "trips": "mon", "perHour": "mon" } },
  "rideTypes": { "total": 41, "rows": [ { "key": "regular", "label": "Regular", "trips": 30, "share": 73.2, "earnings": 160.88 },
                                        { "key": "airport", "label": "Airport", "trips": 2, "share": 4.9, "earnings": 66.48 },
                                        { "key": "reservation", "label": "Reservation", "trips": 3, "share": 7.3, "earnings": 27.63 },
                                        { "key": "other", "label": "Deliveries", "trips": 6, "share": 14.6, "earnings": 42.16 } ] },
  "trends": [ // one point per day (week, this-week, last-week) or per week (month, all)
    { "key": "trips", "label": "Trip count", "value": 41, "format": "int", "delta": { "pct": 16, "dir": "up" }, "points": [12, 15, 14] }
    // also: per_trip, per_shift_hour, tips, airport, reservations
  ],
  "whenToWork": { "title": "When to work", "text": "Your best hours were 4–6 PM: $41.20/hr on the clock." },
  "summaries":  { "reservation": { "trips": 3, "earnings": 27.63, "perTrip": 9.21, "perHour": 16.67 },
                  "airport":     { "trips": 2, "earnings": 66.48, "perTrip": 33.24, "perHour": 20.53 } },
  "expenses":   { "total": 0, "byType": [] },
  "takeaway":   "Up 12% on the same days last week, from one fewer shift. Best time was 5 PM."
}
```

`report-view.js` exposes one function: `PFReport.render(container, data, { onPreset, onRange, onSave })`.
It draws everything above. Claude's script fetches the data, calls it, and appends the kept
sections (by service, ride mix by Uber level, shifts list) below.

`whenToWork` and `takeaway` are sentences **built by rules on the server from these numbers. No
AI call.** A sentence is left out (null) when its numbers are too thin to support it.

## Must be preserved

**Calculations.** These stay where they are (server and Claude's script), and the new view must
not redo or "simplify" them:
- **Lead with the last shift**, never "today" or "yesterday" (dashboard top card).
- **Compare the same elapsed days**, and print the shift count with any comparison. Every
  "vs. prior" uses this rule.
- **Never read a rate from a view's rate column.** Divide the raw pair. A missing denominator
  shows "—", never $0.00.
- **The headline rate is per shift hour** (clock-in to clock-out).
- Per-service hourly rates divide **timed income only** and show coverage ("62% timed",
  "no times recorded").
- **The bulk import (DCF-0000 / WCF-0000) stays out of all reporting.** The Report tab says what
  was set aside.
- DoorDash active time is preferred over dash time when present.
- Airport and reservation rides are **Uber only**, and each is compared with rides that are
  neither. Rows drawn from too few rides are faded, not hidden.
- Weeks start Monday. Times are Central.
- Shift assignment, ingest and reconciliation are server rules. The redesign doesn't touch them.

**Features (records page):**
- the tabs Income, Expenses, Shifts, Weeks, Months and Report
- the filters (dates, platform, ride type, Uber level, surge/bonus); on a phone they sit behind
  the Filters button
- the Find box
- the + Add form for income, expenses and shifts
- the summary strip (average per ride, per trip hour and per mile for any filter)
- "Mark these N as reservations"
- the pager
- the record detail panels: screenshot, shift, ticking airport/reservation, edit, delete
- the income row's earnings bars
- the view kept in the URL (`rememberView()`), so pull-to-refresh stays put
- the "Patforce has been updated" bar
- Save as image: it cuts the report into readable parts, each with Copy, Save and Share

**Features (dashboard `/`):**
- Needs a minute
- Today so far / Last shift
- This week so far
- Uber Pro
- Per shift
- Per hour clocked in
- Where the money comes from
- Costs

**Kept report sections** (restyled, below the new ones):
- the by-service table
- ride mix by Uber level (sparkline trends)
- airport and reservation comparison
- when you earn most (hour and weekday)
- expenses by category
- the shifts list
- the "excludes N bulk-imported records" note

## Tasks and dependencies

| # | Who | Task | Needs first | Done when |
| --- | --- | --- | --- | --- |
| A1 | Claude | Move the pages' CSS into `public/patforce/*.css`, with an empty `theme.css` | — | **Done 2026-12-02.** Every element measured the same before and after; `test:paths` 337/337 |
| A2 | Claude | `GET /api/records/report` exactly as above, with tests (the fixture `design/fixtures/report.json` is already written) | — | new cases in `test/records-api.test.js` pass, including an empty period and no prior period; old suites pass |
| C1 | Codex | `theme.css` (tokens + every `pf-` class) and `design/gallery.html` | A1 | the gallery opened from the branch looks like the mockup at 1280px and 375px, no console errors |
| C2 | Codex | restyle the other tabs, filters, tables, dialogs, toast and update bar in `records.css`, plus the header markup (gradient, logo colour) | C1 | every tab looks like the mockup's style at both widths; every feature above still there |
| C3 | Codex | restyle the dashboard in `dashboard.css` | C1 | same check |
| C4 | Codex | `report-view.js`: `PFReport.render()` drawing every section from `design/fixtures/report.json`, shown in the gallery | C1; the shape above (fixed now, so it can start before A2 lands) | the gallery's report matches the mockup with fixture data at both widths |
| G1 | ChatGPT | the car: white Tesla Model Y, black rims, the same three-quarter front angle as the mockup, transparent background, WebP about 1200px wide, under 250 KB. Optional: the KPI icons as SVG | — | file in `public/patforce/img/car.webp`; until then C4 leaves the space empty |
| A3 | Claude | wire the Report tab: chips and range bar call the API, `PFReport.render`, kept sections below, Save as image on the header's share icon, `rememberView()` keeps the preset | A2, C4 | the in-app browser at both widths with fake data; `test:browser` and `test:mix` pass |
| A4 | Claude | merge everything on the branch, run every suite, screenshot every tab at both widths, `careful-review` against this plan, show Patrick a local preview | C2, C3, A3, G1 | Patrick has seen it |
| A5 | Patrick | approve the merge to `main`; Claude then merges, deploys and updates boss | A4 | |

`<meta name="theme-color">` in `server.js` is still orange. Claude changes it to the header
colour after C2.

## STOP AND ASK (Patrick decides)

- **Mockup labels that don't fit Patforce.** "Pull & fill out", "Per pull" and "Customer earned"
  have no clear meaning here. Until Patrick says otherwise, the six cards stay today's six
  (above), and the "Customer earned" trend shows **Tips**.
- **A web font** (e.g. Inter from Google). It would send every page load to Google. Default:
  system fonts.
- **The app icon and favicon** (orange bars today). Default: unchanged.
- **login.html / setup.html.** Default: out of scope.
- **Dropping any feature or report section** listed above.
- **Merging to `main` and deploying.**
