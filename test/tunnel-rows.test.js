// Tunnel rows on the node cards: the acceptance cases from the quantum-safe review
// (handoffs repo, notes/homelab-quantum-safe.md). No database, no browser:
//   node test/tunnel-rows.test.js
// Loads the code between the "BEGIN tunnel-rows" / "END tunnel-rows" markers in
// public/index.html and checks the exact row text (the ⚠ icon is CSS, not text).
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const m = html.match(/\/\/ BEGIN tunnel-rows[\s\S]*?\n([\s\S]*?)\/\/ END tunnel-rows/);
assert(m, 'tunnel-rows markers not found in public/index.html');
const { tunnelRows } = new Function(`${m[1]}; return { tunnelRows };`)();

const NOW = 1_800_000_000;
const tun = (name, o) => ({ name, running: true, version: '2026.7.3', at: NOW - 30, conns: [], ...o });
const text = rows => rows.map(r => r.text);
let failed = 0;
function check(label, got, want) {
  try { assert.deepStrictEqual(got, want); console.log(`ok   ${label}`); }
  catch { failed++; console.log(`FAIL ${label}\n     want: ${JSON.stringify(want)}\n     got:  ${JSON.stringify(got)}`); }
}

// Healthy rows used as the "other" connector where a case is about one tunnel.
const pixitOk = tun('main', { version: '2026.3.0', active: 4, conns: [0, 1, 2, 3].map(i => ({ i, proto: 'quic', pq: true })) });

// 1. QUIC, ML-KEM second in the offered list (the collector reports pq:true for that).
check('QUIC with ML-KEM offered second',
  text(tunnelRows('bee', [tun('storystash', { active: 1, conns: [{ i: 0, proto: 'quic', pq: true }] })], NOW)),
  ['StoryStash · 1 active · QUIC · ML-KEM configured']);

// 2. HTTP/2 with ML-KEM matched.
const closetH2 = tunnelRows('boss', [tun('closet', { active: 1, conns: [{ i: 0, proto: 'http2', pq: true }] })], NOW);
check('HTTP/2 with ML-KEM', text(closetH2), ['Closet · 1 active · HTTP/2 · ML-KEM configured']);
check('HTTP/2 is flagged as a transport alert', closetH2[0].warn, true);

// 3. Mixed connections.
check('mixed QUIC + HTTP/2, one without ML-KEM',
  text(tunnelRows('bee', [tun('storystash', { active: 2, conns: [
    { i: 0, proto: 'quic', pq: true }, { i: 1, proto: 'http2', pq: false }] })], NOW)),
  ['StoryStash · 2 active · QUIC + HTTP/2 · ML-KEM configured on 1/2 · 1 absent']);

// 4. Older Pixit connector, HTTP/2, no matched curve line.
check('older Pixit, no curve line',
  text(tunnelRows('pimax', [
    tun('main', { version: '2026.3.0', active: 1, conns: [{ i: 0, proto: 'http2', pq: null }] }),
    tun('storystash', { active: 4, conns: [0, 1, 2, 3].map(i => ({ i, proto: 'quic', pq: true })) })], NOW)),
  ['Pixit · 1 active · HTTP/2 · ML-KEM unknown', 'StoryStash · 4 active · QUIC · ML-KEM configured']);

// 5. Failed reconnect: metrics say zero live, collector reports no live connections.
const down = tunnelRows('boss', [tun('closet', { active: 0, conns: [] })], NOW);
check('failed reconnect is Down', text(down), ['Closet · Down · 0 active']);
check('Down is flagged', down[0].warn, true);

// 6. Restart reusing index 0, new run has no curve line, metrics say live.
check('restart with reused index',
  text(tunnelRows('bee', [tun('storystash', { active: 1, conns: [{ i: 0, proto: 'quic', pq: null }] })], NOW)),
  ['StoryStash · 1 active · QUIC · ML-KEM unknown']);

// 7. Missing or stale telemetry on bee; pimax keeps its own healthy rows; x8 shows nothing.
check('bee with no tunnel data', text(tunnelRows('bee', undefined, NOW)), ['StoryStash · Telemetry missing']);
check('bee with an empty list', text(tunnelRows('bee', [], NOW)), ['StoryStash · Telemetry missing']);
check('bee with an expired sample',
  text(tunnelRows('bee', [tun('storystash', { at: NOW - 3600, active: 4, conns: [] })], NOW)),
  ['StoryStash · Telemetry missing']);
check('pimax unaffected by bee',
  text(tunnelRows('pimax', [pixitOk, tun('storystash', { active: 4, conns: [0, 1, 2, 3].map(i => ({ i, proto: 'quic', pq: true })) })], NOW)),
  ['Pixit · 4 active · QUIC · ML-KEM configured', 'StoryStash · 4 active · QUIC · ML-KEM configured']);
check('x8 has no expected connector', text(tunnelRows('x8', [], NOW)), []);

// Extra edges the collector can produce.
check('metrics unreadable -> Telemetry missing',
  text(tunnelRows('boss', [tun('closet', { active: null, conns: [{ i: 0, proto: 'quic', pq: true }] })], NOW)),
  ['Closet · Telemetry missing']);
check('unit stopped -> Down',
  text(tunnelRows('boss', [tun('closet', { running: false, active: null })], NOW)),
  ['Closet · Down · 0 active']);
check('live count above what the logs still show (rotated) -> partly unknown',
  text(tunnelRows('boss', [tun('closet', { active: 4, conns: [{ i: 0, proto: 'quic', pq: true }, { i: 1, proto: 'quic', pq: true }] })], NOW)),
  ['Closet · 4 active · QUIC · ML-KEM configured on 2/4 · 2 unknown']);
check('unexpected tunnel is still shown under its unit name',
  text(tunnelRows('boss', [tun('closet', { active: 1, conns: [{ i: 0, proto: 'quic', pq: true }] }),
                           tun('test', { active: 1, conns: [{ i: 0, proto: 'quic', pq: true }] })], NOW)),
  ['Closet · 1 active · QUIC · ML-KEM configured', 'test · 1 active · QUIC · ML-KEM configured']);
check('junk entries are ignored', text(tunnelRows('x8', [null, 3, { name: 5 }], NOW)), []);
check('healthy QUIC row is not flagged', tunnelRows('boss', [tun('closet', { active: 1, conns: [{ i: 0, proto: 'quic', pq: true }] })], NOW)[0].warn, false);

// Fewer live connections (metrics) than the logs still show: the count can't say which
// connection survived, so properties the logged connections disagree on become unknown.
check('1 active, logs show QUIC+ML-KEM and HTTP/2 without -> both unknown',
  text(tunnelRows('bee', [tun('storystash', { active: 1, conns: [{ i: 0, proto: 'quic', pq: true }, { i: 1, proto: 'http2', pq: false }] })], NOW)),
  ['StoryStash · 1 active · transport unknown · ML-KEM unknown']);
check('2 active, logs show 3 that all agree -> still confirmed',
  text(tunnelRows('boss', [tun('closet', { active: 2, conns: [0, 1, 2].map(i => ({ i, proto: 'quic', pq: true })) })], NOW)),
  ['Closet · 2 active · QUIC · ML-KEM configured']);
check('1 active, logs show 2 with the same transport but mixed offers',
  text(tunnelRows('boss', [tun('closet', { active: 1, conns: [{ i: 0, proto: 'quic', pq: true }, { i: 1, proto: 'quic', pq: null }] })], NOW)),
  ['Closet · 1 active · QUIC · ML-KEM unknown']);

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all passed');
