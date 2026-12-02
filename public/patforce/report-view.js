/* The server owns the figures and comparisons. This view only formats and draws them. */
(() => {
  'use strict';

  const missing = '—';
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
  const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  const compactMoney = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
  const calendarDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const calendarDayWithYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const presets = [
    ['today', 'Today'],
    ['this-week', 'This week'], ['last-week', 'Last week'], ['this-month', 'This month'], ['all', 'All time']
  ];
  const metrics = [
    ['earnings', 'Earnings', 'money'], ['trips', 'Trips', 'int'], ['perHour', 'Per hour', 'money']
  ];
  const tones = ['indigo', 'rose', 'green', 'violet', 'amber', 'teal'];
  const rideColors = { regular: '--pf-violet', airport: '--pf-blue', reservation: '--pf-teal', other: '--pf-dim' };
  const iconPaths = {
    calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2"/>',
    save: '<path d="M12 16V3m-4 4 4-4 4 4M5 12v8h14v-8"/>',
    money: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 4 16 4 16 0V6M4 12v6c0 4 16 4 16 0v-6"/>',
    receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6"/>',
    clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2m-4-13h4"/>',
    road: '<path d="M7 3 3 21m14-18 4 18m-9-18v3m0 4v3m0 4v4"/>',
    car: '<path d="m5 10 2-5h10l2 5M3 17v-5l2-2h14l2 2v5H3Zm2 0v2m14-2v2M6 14h2m8 0h2"/>',
    chart: '<path d="M3 3v18h18M7 17v-5m5 5V8m5 9V5"/>',
    trend: '<path d="m3 17 5-5 4 3 8-9m-6 0h6v6"/>',
    pie: '<circle cx="12" cy="12" r="8"/><path d="M12 4v8l6 5"/>',
    plane: '<path d="M4 14l16-9-5 15-3-6-8 0Zm8 0 8-9"/>',
    bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6l1-8Z"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>'
  };
  const kpiIcons = ['money', 'receipt', 'money', 'clock', 'clock', 'road'];
  const stripIcons = ['car', 'clock', 'road', 'money'];

  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);

  function format(value, kind) {
    if (!Number.isFinite(value)) return missing;
    if (kind === 'money') return money.format(value);
    if (kind === 'int') return integer.format(value);
    if (kind === 'hours') return number.format(value) + ' hr';
    if (kind === 'miles') return number.format(value) + ' mi';
    return number.format(value);
  }

  function icon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name]}</svg>`;
  }

  const tile = name => `<span class="pf-ico">${icon(name)}</span>`;
  const heading = (title, glyph, extra = '') => `<div class="pf-panel-h">${tile(glyph)}<h3>${title}</h3>${extra}</div>`;
  const note = text => text ? `<p class="pf-report-note">${escape(text)}</p>` : '';
  const dayLabel = (date, withYear) => (withYear ? calendarDayWithYear : calendarDay).format(new Date(date + 'T00:00:00Z'));
  const shiftCount = value => `${format(value, 'int')} ${value === 1 ? 'shift' : 'shifts'}`;

  function delta(value, detail = '') {
    if (!value || !Number.isFinite(value.pct)) return `<span class="pf-delta flat" aria-label="No comparison">${missing}</span>`;
    const tone = value.good === true ? 'up' : value.good === false ? 'down' : 'flat';
    const mark = value.dir === 'up' ? '↑' : value.dir === 'down' ? '↓' : '→';
    const direction = value.dir === 'up' ? 'Up' : value.dir === 'down' ? 'Down' : 'Unchanged';
    return `<span class="pf-delta ${tone}"><span aria-hidden="true">${mark}</span><span class="pf-sr-only">${direction} </span>
      ${number.format(Math.abs(value.pct))}%${detail}</span>`;
  }

  function reportHeader(period, prior) {
    const comparison = prior
      ? `${shiftCount(period.shifts)} vs. ${shiftCount(prior.shifts)} in ${escape(prior.label)}`
      : shiftCount(period.shifts);
    const last = period.through || period.end;
    const crossesYear = period.start?.slice(0, 4) !== last?.slice(0, 4);
    const range = period.start && last
      ? `${dayLabel(period.start, crossesYear)}${period.start === last ? '' : ' – ' + dayLabel(last, crossesYear)}`
      : escape(period.label);
    return `<header class="pf-head pf-report-head">
      <div><h2>Driving Report</h2><p>${escape(period.label)} · ${comparison}</p></div>
      <button type="button" class="pf-btn pf-report-save" data-pf-save>${icon('save')} Save as image</button>
    </header>
    <div class="pf-panel pf-report-period">
      <details>
        <summary class="pf-range">${icon('calendar')} <span>${range}</span> ${icon('chevron')}</summary>
        <form class="pf-report-range-form">
          <label>Period <select name="grain">${['day', 'week', 'month'].map(grain =>
            `<option value="${grain}"${period.grain === grain ? ' selected' : ''}>${grain[0].toUpperCase() + grain.slice(1)}</option>`).join('')}</select></label>
          <label>Date <input type="date" name="date" value="${escape(period.start)}" required></label>
          <button type="submit" class="pf-btn pf-btn-primary">Apply</button>
        </form>
      </details>
      <div class="pf-chips" role="group" aria-label="Report period">
        ${presets.map(([key, label]) => `<button type="button" class="pf-chip" data-pf-preset="${key}" aria-pressed="${key === period.preset}">${label}</button>`).join('')}
      </div>
    </div>`;
  }

  function overview(kpis, hero, strip, car) {
    return `<div class="pf-report-overview"><section class="pf-hero" aria-label="Headline earnings rate">
      <div><span class="pf-hero-k">${escape(hero.label)}</span>
        <strong class="pf-hero-v">${format(hero.value, 'money')}${Number.isFinite(hero.value) ? `<span class="pf-hero-unit">${escape(hero.unit)}</span>` : ''}</strong>
        ${delta(hero.delta, Number.isFinite(hero.delta?.was) ? ` vs. ${format(hero.delta.was, 'money')}${escape(hero.unit)}` : '')}</div>
      ${sparkline(hero.line, 'pf-hero-line')}
      ${car ? `<img class="pf-hero-car" src="${escape(car)}" alt="">` : ''}
    </section><section class="pf-kpis" aria-label="Key figures">
      ${kpis.map((item, i) => `<div class="pf-kpi t-${tones[i % tones.length]}">
        ${tile(kpiIcons[i] || 'money')}<span class="pf-k">${escape(item.label)}</span><strong class="pf-v">${format(item.value, item.format)}</strong>
        ${item.sub ? `<span class="pf-s">${escape(item.sub)}</span>` : ''}${delta(item.delta)}</div>`).join('')}
    </section></div>
    <section class="pf-strip" aria-label="Trip and driving totals">
      ${strip.map((item, i) => `<div class="pf-strip-item">${tile(stripIcons[i] || 'money')}
        <div><span>${escape(item.label)}</span><strong>${format(item.value, item.format)}</strong></div></div>`).join('')}
    </section>`;
  }

  function sparkline(points, cssClass) {
    const values = (points || []).filter(Number.isFinite);
    if (!values.length) return '';
    const low = Math.min(...values);
    const span = Math.max(...values) - low;
    // Map to SVG coordinates and leave a visible break anywhere the API has a missing point.
    const segments = [[]];
    points.forEach((value, i) => {
      if (!Number.isFinite(value)) {
        if (segments.at(-1).length) segments.push([]);
        return;
      }
      const x = points.length === 1 ? 72 : 3 + i * 138 / (points.length - 1);
      const y = span ? 33 - (value - low) * 26 / span : 20;
      segments.at(-1).push([x, y]);
    });
    return `<svg class="${cssClass}" viewBox="0 0 144 40" preserveAspectRatio="none" aria-hidden="true">
      ${segments.filter(segment => segment.length).map(segment => {
        const pairs = segment.map(point => point.join(',')).join(' ');
        if (segment.length === 1) return `<circle cx="${segment[0][0]}" cy="${segment[0][1]}" r="2" fill="currentColor"/>`;
        return `<polygon points="${segment[0][0]},40 ${pairs} ${segment.at(-1)[0]},40" fill="currentColor" opacity=".14"/>
          <polyline points="${pairs}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
      }).join('')}</svg>`;
  }

  function barChart(source, metric) {
    const [key, , kind] = metric;
    const slots = source.slots;
    const values = slots.map(slot => slot[key]).filter(Number.isFinite);
    if (!values.length) return `<p class="pf-report-note">${missing} No values for this period.</p>`;
    const low = Math.min(0, ...values);
    const high = Math.max(0, ...values);
    const span = high - low || 1;
    const scale = value => (value - low) / span * 100;
    const peak = slots.find(slot => slot.key === source.peak?.[key]);
    const steps = high === low ? [0] : [high, (high + low) / 2, low];
    const scaleFormat = kind === 'money' ? compactMoney : compact;
    return `<div class="pf-report-chart-key">${peak && Number.isFinite(peak[key])
      ? `<span class="pf-peak-tag">Peak: ${escape(peak.label)} · ${format(peak[key], kind)}</span>` : ''}</div>
      <div class="pf-bars pf-bars-columns${slots.length > 9 ? ' pf-bars-dense' : ''}${high === low ? ' pf-bars-zero' : ''}">
        <div class="pf-axis pf-bars-scale" aria-hidden="true">${steps.map(value =>
          `<span>${scaleFormat.format(value)}</span>`).join('')}</div>
        <ul class="pf-bars-plot">${slots.map(slot => {
          const value = slot[key];
          const style = Number.isFinite(value) ? `style="--pf-bar-height:${Math.abs(scale(value) - scale(0))}%;--pf-bar-base:${scale(Math.min(value, 0))}%"` : '';
          const label = escape(slot.label);
          return `<li class="pf-bar-column" ${style}>
            ${Number.isFinite(value) ? `<span class="pf-bar${slot.thin ? ' faded' : ''}${slot === peak ? ' pf-bar-peak' : ''}" aria-hidden="true"></span>` : ''}
            <span class="pf-bar-label" aria-hidden="true">${escape(slot.label.replace(/\s*([AP])M$/, '$1'))}</span>
            <span class="pf-sr-only">${label}, ${format(value, kind)}${slot.thin ? ', limited data' : ''}</span></li>`;
        }).join('')}</ul></div>`;
  }

  function chartPanel(key, label, source) {
    const insight = source.insight;
    const options = `<div class="pf-seg" role="group" aria-label="${label} measure">${metrics.map(([metric, name], i) =>
      `<button type="button" data-pf-metric="${metric}" aria-pressed="${i === 0}">${name}</button>`).join('')}</div>`;
    return `<section class="pf-panel" data-pf-chart="${key}">
      ${heading(label, 'chart', options)}${note(source.note)}
      ${Number.isFinite(source.rides) ? note(`${format(source.rides, 'int')} timed ${source.rides === 1 ? 'ride' : 'rides'}`) : ''}
      <div class="pf-report-chart" aria-live="polite">${barChart(source, metrics[0])}</div>
      ${insight ? `<div class="pf-insight"><div><strong>Earnings insight</strong>
        <div>${[Number.isFinite(insight.avgPerHour) && `${format(insight.avgPerHour, 'money')}/hr average`,
          insight.best && `Best: ${escape(insight.best.label)} (${format(insight.best.value, 'money')})`,
          insight.next && `Next: ${escape(insight.next.label)} (${format(insight.next.value, 'money')})`].filter(Boolean).join(' · ') || missing}</div></div></div>` : ''}
    </section>`;
  }

  function rideTypes(data) {
    let offset = 0;
    const sectors = data.rows.map(row => {
      if (!Number.isFinite(row.share) || row.share <= 0) return '';
      const color = rideColors[row.key] || '--pf-dim';
      const ring = `<circle cx="50" cy="50" r="38" pathLength="100" stroke="var(${color})"
        stroke-dasharray="${row.share} ${100 - row.share}" stroke-dashoffset="${-offset}"/>`;
      offset += row.share;
      return ring;
    });
    return `<section class="pf-panel pf-report-ride-types">${heading('Ride Type Breakdown', 'pie')}
      <div class="pf-report-ride-mix"><div class="pf-report-donut">
        <svg class="pf-donut" viewBox="0 0 100 100" aria-hidden="true"><g fill="none" stroke-width="14" transform="rotate(-90 50 50)">
          <circle cx="50" cy="50" r="38" stroke="var(--pf-violet-lo)"/>${sectors.join('')}</g></svg>
        <div><strong>${format(data.total, 'int')}</strong><span>Trips</span></div></div>
        <ul class="pf-donut-legend" aria-label="Ride types, trip counts, shares and earnings">${data.rows.map(row => `<li>
          <span style="color:var(${rideColors[row.key] || '--pf-dim'})" aria-hidden="true"></span><strong>${escape(row.label)}</strong>
          <span>${Number.isFinite(row.trips) ? `${format(row.trips, 'int')} ${row.trips === 1 ? 'trip' : 'trips'}` : missing}</span>
          <span>${Number.isFinite(row.share) ? number.format(row.share) + '%' : missing}</span>
          <span>${format(row.earnings, 'money')}</span></li>`).join('')}</ul>
      </div>${Number.isFinite(data.both) && data.both > 0 ? note(`${format(data.both, 'int')} reserved airport ${data.both === 1 ? 'ride is' : 'rides are'} included in Airport.`) : ''}
    </section>`;
  }

  function trends(items) {
    return `<section class="pf-panel">${heading('Key Trends', 'trend')}<div class="pf-trends">
      ${items.map((item, i) => `<div class="pf-trend t-${tones[i % tones.length]}">
        <span class="pf-k">${escape(item.label)}</span><strong class="pf-v">${format(item.value, item.format)}</strong>
        ${delta(item.delta)}${sparkline(item.points, 'pf-spark')}</div>`).join('')}
    </div></section>`;
  }

  const callout = (title, body) => `<div class="pf-callout">${tile('bolt')}<div><strong>${escape(title)}</strong><p>${escape(body)}</p></div></div>`;
  const row = (label, value) => `<tr><th scope="row">${escape(label)}</th><td>${value}</td></tr>`;
  const percent = value => Number.isFinite(value) ? `${value > 0 ? '+' : ''}${number.format(value)}%` : missing;

  function summary(title, glyph, data) {
    return `<section class="pf-panel">${heading(title, glyph)}<table class="pf-mini" aria-label="${title}">
      <tbody>${row('Trips', format(data?.trips, 'int'))}${row('Earnings', format(data?.earnings, 'money'))}
      ${row('Per trip', format(data?.perTrip, 'money'))}${row('Per hour', format(data?.perHour, 'money'))}
      ${row('Per mile', format(data?.perMile, 'money'))}</tbody></table>
      ${data?.vsRegular ? `<div class="pf-insight">Vs. regular: ${percent(data.vsRegular.perRide)} per trip,
        ${percent(data.vsRegular.perHour)} per hour, ${percent(data.vsRegular.perMile)} per mile</div>` : ''}</section>`;
  }

  function expenses(data) {
    return `<section class="pf-panel">${heading('Expense Summary', 'receipt')}
      <table class="pf-mini" aria-label="Expense summary"><tbody>${data.byType.map(entry =>
        row(`${entry.type} · ${format(entry.count, 'int')} ${entry.count === 1 ? 'entry' : 'entries'}`, format(entry.amount, 'money'))).join('')}</tbody>
        <tfoot>${row('Total expenses', format(data.total, 'money'))}</tfoot></table>
    </section>`;
  }

  function render(container, data, { onPreset, onRange, onSave } = {}) {
    const root = document.createElement('div');
    root.className = 'pf-report';
    root.innerHTML = `${reportHeader(data.period, data.prior)}
      ${overview(data.kpis, data.hero, data.strip, container.dataset.pfCar)}
      <div class="pf-report-columns">${chartPanel('byHour', 'Hourly Report', data.byHour)}${rideTypes(data.rideTypes)}</div>
      ${trends(data.trends)}
      ${data.whenToWork ? callout(data.whenToWork.title, data.whenToWork.text) : ''}
      <div class="pf-report-columns">${chartPanel('byWeekday', 'Earnings by Day of Week', data.byWeekday)}${expenses(data.expenses)}</div>
      <div class="pf-report-columns pf-report-summary-pair">
        ${summary('Reservation Summary', 'calendar', data.summaries.reservation)}
        ${summary('Airport Summary', 'plane', data.summaries.airport)}
      </div>
      ${data.takeaway ? callout('Overall Takeaway', data.takeaway) : ''}`;

    root.querySelector('[data-pf-save]').disabled = !onSave;
    root.querySelector('[data-pf-save]').addEventListener('click', () => onSave?.());
    root.querySelectorAll('[data-pf-preset]').forEach(button => {
      button.disabled = !onPreset;
      button.addEventListener('click', () => onPreset?.(button.dataset.pfPreset));
    });
    const form = root.querySelector('.pf-report-range-form');
    form.querySelector('button').disabled = !onRange;
    form.addEventListener('submit', event => {
      event.preventDefault();
      const fields = new FormData(form);
      form.closest('details').open = false;
      onRange?.({ grain: fields.get('grain'), date: fields.get('date') });
    });
    root.querySelectorAll('[data-pf-chart]').forEach(panel => {
      const source = data[panel.dataset.pfChart];
      const buttons = panel.querySelectorAll('[data-pf-metric]');
      buttons.forEach(button => button.addEventListener('click', () => {
        const metric = metrics.find(([key]) => key === button.dataset.pfMetric);
        buttons.forEach(option => option.setAttribute('aria-pressed', String(option === button)));
        panel.querySelector('.pf-report-chart').innerHTML = barChart(source, metric);
      }));
    });
    container.replaceChildren(root);
  }

  window.PFReport = { render };
})();
