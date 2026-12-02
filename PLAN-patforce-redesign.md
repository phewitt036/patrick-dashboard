# Patforce redesign: plan

Branch: `patforce-redesign`. Written 2026-12-02 by Claude (Opus) with Patrick.
Two builders share this branch: **Claude Code** and **Codex** (ChatGPT's coding agent).
Shared status note: `notes/patforce-redesign.md` in the private `handoffs` repo.

## Goal

Make all of Patforce look like `design/mockup-report.webp`, a mockup ChatGPT drew. Its numbers
are made up. Copy its look, not its data. That means:

- an indigo-to-violet gradient header in place of today's orange
- soft white cards on a pale lavender background, with rounded corners and light shadows
- a coloured icon tile on every number card
- pill-shaped period chips, with the selected one filled in
- one big gradient "earnings" card with a soft line drawn across it
- bar charts in violet, with the best bar labelled
- small trend cards that each show a sparkline and a "+12% vs. prior" line
- a one-line takeaway at the bottom of the report

Patrick chose (2026-12-02):

- **The whole app:** the Report tab, the other tabs (Income, Expenses, Shifts, Weeks, Months), the
  dialogs, and the Patforce dashboard at `/`.
- **Report periods:** This week / Last week / This month / All time chips, plus a date dropdown
  at the top for any other day, week or month.
- He gave no preference on the big card or the old report parts, so these defaults apply:
  - The big card shows **per hour on the clock** (earnings over shift hours) in large type and
    **per hour on a trip** smaller beside it.
  - The by-service table, the ride mix trends by Uber level and the shifts list **stay**, restyled,
    below the new sections.

## Rules for both builders

1. **This repo is public.** No real income figures, exports, screenshots of real data, `.env`
   or keys in any commit, file, comment or PR text. Fake numbers in mockups and galleries are fine.
2. **Never push or merge to `main`.** Pushing `main` deploys the live site. Work goes to
   `patforce-redesign` (Claude) or to a pull request into it (Codex). Only Patrick says when
   it merges.
3. **Stay in your own files** (the table below). If you need a change in someone else's file,
   write it in the handoffs note instead of making it.
4. **Light theme only.** No dark mode.
5. **No build step, no framework, no new npm packages.** Plain HTML, CSS and JS as today.
6. **No outside images or icon fonts.** Icons are inline SVG. The car in the mockup's big card is
   left out: draw the soft line only. Fonts stay system fonts (see STOP AND ASK).
7. **Keep what works.** Every button, filter, dialog, keyboard path and phone layout that exists
   today must still be there and still work. This is a re-skin plus new report sections, not a
   rewrite. The phone layout (under 640px) matters most: Patrick uses Patforce on a Pixel.
8. Keep comments in the existing style: say why, in plain words.

## Who owns which files

| File | Owner | What |
| --- | --- | --- |
| `public/patforce/theme.css` (new) | Codex | design tokens and shared components (below) |
| `public/patforce/records.css` (new, from step A1) | Codex | styles for the records page |
| `public/patforce/dashboard.css` (new, from step A1) | Codex | styles for the dashboard at `/` |
| `design/gallery.html` (new) | Codex | every component on one static page with fake data, for review |
| `public/records.html` markup (`<header>`, `<main>`, dialogs) | Codex | small markup changes the look needs, e.g. icons in the header |
| `public/records.html` `<script>` | Claude | all behaviour, including the new Report tab |
| `public/dashboard.html` `<script>` | Claude | behaviour |
| `routes/records.js`, `test/*` | Claude | the report's new numbers, and tests |
| `PLAN-patforce-redesign.md` | Claude | this plan |

Also orange today, to be changed with the colours:
- the header logo's fill `#d97706` in `records.html` markup (Codex)
- the small inline `<style>` block for the "Patforce has been updated" bar, left in both pages
  beside its script (Codex may restyle it in place)
- `<meta name="theme-color">` in `server.js` (Claude, once Codex names the header colour)
- the icons in `public/patforce/` (STOP AND ASK)

`public/login.html` and `public/setup.html` are **not** in scope: Patrick's personal command
centre shares them.

## Class names both sides use

Claude's JS builds these elements and Codex's CSS styles them. Don't rename one without the other.
New classes start with `pf-`, so the old styles can be retired one by one.

| Class | What it is |
| --- | --- |
| `pf-head` | the gradient page header (title, subtitle, action icons) |
| `pf-tabs`, `pf-tab` | the tab row; the selected tab carries `aria-selected="true"` |
| `pf-chips`, `pf-chip` | period chips; the selected one carries `aria-pressed="true"` |
| `pf-range` | the date dropdown bar ("Dec 26 (Thu) – Jan 1 (Wed)" with a chevron) |
| `pf-panel` | a white rounded section box, with `pf-panel-h` for its title row (icon, title, sub-line, optional toggle on the right) |
| `pf-kpis`, `pf-kpi` | number-card grid and card; inside: `pf-ico` (icon tile), `pf-k` (label), `pf-v` (value), `pf-s` (sub-line), `pf-delta` with `up` / `down` / `flat` |
| tone classes `t-indigo t-rose t-green t-violet t-amber t-teal` | already exist; they colour a card's icon tile and label |
| `pf-hero` | the big gradient earnings card: `pf-hero-k`, `pf-hero-v`, `pf-hero-unit`, `pf-hero-side` (the smaller trip rate), `pf-delta`, and an `svg.pf-hero-line` |
| `pf-strip`, `pf-strip-item` | the row of four small stats under the hero (icon, label, value) |
| `pf-seg` (buttons inside, `aria-pressed`) | a segmented toggle, e.g. Earnings / Trips / Per hour |
| `pf-bars` | a bar chart: `pf-bar` (with `faded` for thin data), `pf-bar-peak`, `pf-peak-tag` (the "Peak: $52.36" label), `pf-axis` |
| `pf-insight` | the slim line under a chart (lightning icon, bold lead, facts) |
| `pf-donut` | the ride type ring (SVG) with `pf-donut-legend` rows: swatch, name, trips, share, money |
| `pf-trends`, `pf-trend` | small trend cards: `pf-k`, `pf-v`, `pf-delta`, `svg.pf-spark` |
| `pf-callout` | the "When to work" and "Overall takeaway" boxes (icon, bold title, text, chevron) |
| `pf-mini` | a two-column summary table (Reservation summary, Airport summary) |
| `pf-btn`, `pf-btn-primary`, `pf-btn-ghost` | buttons |
| `pf-table` | record tables on the other tabs |

Charts are drawn by Claude's JS as inline SVG or divs. Colours come from CSS custom properties
in `theme.css` (`--pf-violet`, `--pf-violet-2`, `--pf-violet-lo`, `--pf-grad`, ...), never
hard-coded in JS. Codex names the tokens. Claude reads them.

## Steps, in order

**A1. Claude: pull the CSS out of the pages (first; nobody else starts until it is pushed).**
**Done 2026-12-02:** every element's position, size, colours and font measured the same before
and after on the Income and Report tabs, and `test:paths` passes 337/337.
Move `records.html`'s `<style>` block into `public/patforce/records.css`, and `dashboard.html`'s
into `public/patforce/dashboard.css`. Link them with `<link rel="stylesheet">`, and link
`theme.css` before them (empty at first). Change nothing else.
*Check:* the pages look exactly as before (screenshots before and after in the in-app browser
with fake data); `npm run test:browser` and `npm run test:paths` pass; the CSS files load on
the Patforce host as well as on `/records`.

**C1. Codex: `theme.css` and `design/gallery.html`.**
Tokens: colours, the gradient, radii, shadows, spacing and type scale. Components: every class
in the table above. The gallery shows each one with fake numbers at 1280px and 375px widths.
*Check:* Patrick and Claude open `design/gallery.html` straight from the branch. It should look
like the mockup, with no console errors.

**A2. Claude, at the same time as C1: the report's new numbers.**
`GET /api/records/period` gains:
- `grain=all`, plus `This week` / `Last week` / `This month` as presets in the page
- `prior`: the same totals for the period before, **over the same number of elapsed days** (a
  week that is 3 days old is compared with the first 3 days of last week). It drives every
  "+12% vs. prior" line, and a delta shows "—" when the prior value is missing or zero
- `byHour` and `byWeekday`: earnings, trips and per hour, from the existing "when you earn most"
  data
- `trend`: one point per sub-period (days in a week, weeks in a month) for the sparklines

The takeaway sentence is built **by rules in JS from these numbers. No AI call.**
*Check:* new cases in `test/records-api.test.js` for each field, including an empty period and a
period with no prior data; old cases still pass.

**C2. Codex: restyle the other tabs** in `records.css`: the header, tabs, filters, tables, the
summary strip, the pager, dialogs, the toast and the update bar, using `theme.css`.
*Check:* every tab at 1280px and 375px in the gallery or on a local run, matching the mockup's
style; nothing that existed before is missing.

**C3. Codex: restyle the dashboard at `/`** in `dashboard.css`. Same check.

**A3. Claude: rebuild the Report tab** in `records.html`'s script, top to bottom like the mockup:
header, range bar, chips, KPI cards with deltas, hero, stat strip, hourly chart (Earnings /
Trips / Per hour), ride type ring, trend cards, "When to work", by hour / by day, reservation
and airport summaries, expenses, takeaway, then the kept parts (by service, ride mix by level,
shifts). Use the class names above. The Save as image button keeps working; it moves to the
header's share icon.
*Check:* the in-app browser at 1280px and 375px with fake data; `npm run test:browser` and
`npm run test:mix` pass; Save as image still makes readable parts.

**A4. Claude: put it together and check.** Merge Codex's pull requests into the branch, run every
test script, take screenshots of every tab at both widths, and have the `careful-review` agent
compare the result with this plan. Then show Patrick on a local preview with fake data.

**A5. Patrick decides.** Merge to `main` (this deploys) and update boss
(`git pull --ff-only` and restart `patforce`), only on his yes.

## STOP AND ASK (Patrick decides these; don't guess)

- **The mockup's "Pull & fill out" and "Per pull" cards.** It isn't clear what they mean. Until
  Patrick says, those two slots show **Per shift hour** and **Per mile**.
- **A web font** (for example Inter from Google Fonts). The CSP allows it, but it sends every page
  load to Google. Default: system fonts.
- **Any picture or illustration** (the car). Default: none.
- **The app icon** (home screen, favicon), orange today. Default: unchanged.
- **login.html / setup.html**: shared with the command centre, so out of scope unless he says.
- **Anything that would drop a feature** that exists today.
- **Merging to main.**

## How Codex gets its work in

Codex in ChatGPT, connected to `phewitt036/patrick-dashboard`, opens pull requests **into
`patforce-redesign`** (never `main`), one per step (C1, C2, C3). Claude reviews and merges them
into the branch, and writes back in the handoffs note if something needs changing.
