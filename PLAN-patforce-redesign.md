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

**`design/fixtures/report.json` is the shape, field for field** (invented values). A test
(`test/report-api.test.js`) fails if the fixture and the real API ever differ in shape, so build
against the fixture and it will fit the real data. In short:

- `period` {preset, grain, label, start, end, through, elapsedDays, shifts, days} and `prior`
  {start, end, label, shifts, days} or null (All time has no comparison)
- `kpis`: always today's six cards, in order, each {key, label, value, format, sub, delta}
- `delta`: {pct, dir: up|down|flat, good: true|false|null} or null. **`good` decides the colour**,
  not `dir`: more expenses is up and not good
- `hero` {label, value, unit, delta (with `was`), line: numbers or null}
- `strip`: four {key, label, value, format}
- `byHour` {note, rides, slots, peak, insight} and `byWeekday` {note, slots, peak}: each slot is
  {key (a string), label, earnings, trips, perHour, thin}, and `peak` names the slot key per metric
  (or null). Uber rides only, and per hour is trip time, exactly as "when you earn most" measures
  it. Show the `note`
- `rideTypes` {total, both, rows: regular, airport, reservation, other("Deliveries")}: a reserved
  airport ride is drawn under Airport so the ring adds up; `both` counts those, for a footnote
- `trends`: six {key, label, format, value, delta, points}
- `whenToWork` {title, text} or null, `summaries` {reservation, airport}, `expenses`
  {total, byType}, `takeaway` a sentence or null
- `format` is money | int | hours | miles. `null` is drawn as "—"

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
| A2 | Claude | `GET /api/records/report`, with tests | — | **Done 2026-12-02.** `test/report-api.test.js` 52/52 (hand-worked figures, cards equal to /period, fixture shape); records-api and ride-mix-api unchanged |
| C1 | Codex | `theme.css` (tokens + every `pf-` class) and `design/gallery.html` | A1 | **Done 2026-12-02** (PR #13). Figures never wrap; sized to their cards |
| C2 | Codex | restyle the other tabs, filters, tables, dialogs, toast and update bar in `records.css`, plus the header markup (gradient, logo colour) | C1 | **Done 2026-12-02** (PR #15). Page scripts byte-for-byte unchanged |
| C3 | Codex | restyle the dashboard in `dashboard.css` | C1 | **Done 2026-12-02** (PR #14) |
| C4 | Codex | `report-view.js`: `PFReport.render()` drawing every section from `design/fixtures/report.json`, shown in the gallery | C1; the shape above (fixed now, so it can start before A2 lands) | **Done 2026-12-02** (PR #16). Strip values ≥15px on phones; checked at 1280, 1024, 768, 640, 412, 375, 320 |
| G1 | ChatGPT | the car: white Tesla Model Y, black rims, the same three-quarter front angle as the mockup, transparent background, WebP about 1200px wide, under 250 KB. Optional: the KPI icons as SVG | — | **Done 2026-12-02.** ChatGPT-generated (two found or redrawn photos turned down: public repo); `img/car.webp` 1200×692, 78 KB; hero layout around it PR #18 |
| A3 | Claude | wire the Report tab: chips and range bar call the API, `PFReport.render`, kept sections below, Save as image on the header's share icon, `rememberView()` keeps the preset | A2, C4 | **Done 2026-12-02.** Default preset This week; `?preset=` or `?grain=&date=` in the URL (old links still open); kept sections read `/period?from=&to=` over the same days; Save as image is PFReport's button and keeps the Copy/Save/Share panel. `test:report` 57/57, `test:mix` 51/51. `test:browser` needs the imported data, so it waits for A4 |
| A4 | Claude | merge everything on the branch, run every suite, screenshot every tab at both widths, `careful-review` against this plan, show Patrick a local preview | C2, C3, A3, G1 | **Checks done 2026-12-02**, on a restored copy of the real data (Codex on x8): test:records 76/76; test:browser 15/16 → 16/16 after its stale expense count was fixed; test:gig 24/25 (the legacy Gig page, untouched and byte-identical to main); test:ingest stops on the same open-shift rule on main. 112 screenshots at seven widths with no scroll, wrapping, clipping or car overlap. Waiting on Patrick to look at the preview |
| A5 | Patrick | approve the merge to `main`; Claude then merges, deploys and updates boss | A4 | |

`<meta name="theme-color">` in `server.js` and the manifest's `theme_color` are the header's `#2b1b84` (done with A3).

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
