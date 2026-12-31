// Hydra Warriors server: serves the game page and runs three matches side by side: free-for-all, 2v2 and 3v3.
// It owns names, player slots, the match clock and the score, and passes everything else between players.
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MODES = { ffa: { max: 6, teams: false }, '2v2': { max: 4, teams: true }, '3v3': { max: 6, teams: true } };
const FILL = 20e3;                                          // a team match starts when full, or this long after both sides have someone
const MATCH = (Number(process.env.MATCH_MINUTES) || 12) * 60e3;
const BREAK = (Number(process.env.BREAK_SECONDS) || 15) * 1e3; // time on the results screen
const TICK = 50;                                            // updates go out 20 times a second

const page = fs.readFileSync(path.join(__dirname, 'index.html'));
function createRoom(key, MAX, teams) {
const players = new Map();                                  // id -> player
let gone = new Map();                                       // scores of people who dropped out of this match
let phase = 'wait', endsAt = 0, match = 1, host = 0, hostSeen = 0;
let startAt = 0;
let world = { e: {} }, worldNew = null;

const left = () => phase === 'wait' ? MATCH : Math.max(0, endsAt - Date.now());
const status = () => ({ players: players.size, max: MAX, phase, left: left() });

const send = (p, o) => { if (p.ws.readyState === 1) p.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); };
const all = o => { const s = JSON.stringify(o); for (const p of players.values()) send(p, s); };
const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
const roster = () => [...players.values()].map(p => ({ id: p.id, name: p.name, char: p.char, k: p.k, d: p.d, tm: p.tm }));
const sendRoster = () => all({ t: 'ro', p: roster() });
const sendPhase = () => all({ t: 'ph', phase, left: left(), soon: startAt ? Math.max(0, startAt - Date.now()) : 0, match, p: roster() });
const side = n => [...players.values()].filter(p => p.tm === n).length;

function cleanName(v) {
  let n = String(v || '').normalize('NFC').replace(/[^\p{L}\p{N} _.\-]/gu, '').replace(/\s+/g, ' ').trim();
  n = [...n].slice(0, 14).join('') || 'Warrior';
  const taken = new Set([...players.values()].map(p => p.name.toLowerCase()));
  if (!taken.has(n.toLowerCase())) return n;
  for (let i = 2; ; i++) { const m = [...n].slice(0, 12).join('') + ' ' + i; if (!taken.has(m.toLowerCase())) return m; }
}

// One player's browser runs the Hydra and the scarabs. If it leaves, hides or stalls, someone else takes over.
function pickHost(not) {
  const now = Date.now(), list = [...players.values()];
  const best = list.filter(p => p.id !== not && !p.hidden && now - p.seen < 1500)[0] || list.filter(p => p.id !== not)[0] || list[0];
  host = best ? best.id : 0; hostSeen = now; all({ t: 'host', id: host });
}

function balance() { // move the newest player over if one side has two more than the other
  while (Math.abs(side(0) - side(1)) > 1) { const big = side(0) > side(1) ? 0 : 1; [...players.values()].filter(p => p.tm === big).pop().tm = 1 - big; }
}

function startMatch() {
  startAt = 0; if (teams) balance();
  match++; gone = new Map(); world = { e: {} }; worldNew = null;
  for (const p of players.values()) { p.k = p.d = 0; p.s = {}; p.new = null; p.fx = []; p.q = []; }
  if (teams ? side(0) && side(1) : players.size >= 2) { phase = 'play'; endsAt = Date.now() + MATCH; } else phase = 'wait';
  sendPhase();
}

function connect(ws) {
  let me = null, count = 0, windowAt = Date.now();
  ws.alive = true; ws.on('pong', () => ws.alive = true); ws.on('error', () => {});
  const joinTimer = setTimeout(() => { if (!me) ws.close(); }, 10e3);

  ws.on('message', raw => {
    const now = Date.now(); if (now - windowAt > 1000) { windowAt = now; count = 0; }
    if (++count > 90) { if (count > 400) ws.terminate(); return; }
    let o; try { o = JSON.parse(raw); } catch { return; }
    if (!isObj(o)) return;

    if (o.t === 'join' && !me) {
      const token = String(o.token || '').slice(0, 40);
      if (token) for (const p of players.values()) if (p.token === token) { drop(p); p.ws.close(); } // same person reconnecting
      if (players.size >= MAX) { ws.send('{"t":"full"}'); return; }
      let id = 1; while (players.has(id)) id++;
      const old = token && gone.get(token);
      me = { id, ws, token, name: cleanName(o.name), char: Math.max(0, Math.min(99, o.char | 0)), tm: !teams ? 0 : old ? old.tm : side(1) < side(0) ? 1 : 0, k: old ? old.k : 0, d: old ? old.d : 0, s: {}, new: null, fx: [], q: [], hidden: false, seen: now, diedAt: 0 };
      players.set(id, me);
      if (!host) { host = id; hostSeen = now; }
      const start = !teams && phase === 'wait' && players.size >= 2;
      send(me, { t: 'in', id, mode: key, teams, host, phase, left: left(), match, name: me.name, back: !!old, p: roster(), s: Object.fromEntries([...players.values()].filter(p => p !== me).map(p => [p.id, p.s])), w: world });
      if (start) startMatch(); else sendRoster();
      all({ t: 'say', s: 'join', a: me.name });
      return;
    }
    if (!me || !players.has(me.id)) return;
    me.seen = now;
    if (o.t === 'hide') { me.hidden = !!o.h; if (me.hidden && host === me.id && players.size > 1) pickHost(me.id); return; }
    if (o.t !== 's') return;
    if (isObj(o.d)) { Object.assign(me.s, o.d); me.new = Object.assign(me.new || {}, o.d); }
    if (Array.isArray(o.f)) for (const f of o.f.slice(0, 40)) if (me.fx.length < 120) me.fx.push(f);
    if (Array.isArray(o.m)) for (const m of o.m.slice(0, 80)) {
      if (!Array.isArray(m) || !isObj(m[1])) continue;
      if (m[0] === 0) { for (const p of players.values()) if (p !== me && p.q.length < 300) p.q.push([me.id, m[1]]); }
      else { const p = players.get(m[0]); if (p && p !== me && p.q.length < 300) p.q.push([me.id, m[1]]); }
    }
    if (isObj(o.w) && host === me.id) {
      hostSeen = now; worldNew = worldNew || { e: {} };
      for (const k of ['h', 's', 'c']) if (o.w[k] !== undefined) world[k] = worldNew[k] = o.w[k];
      if (isObj(o.w.e)) { Object.assign(world.e, o.w.e); Object.assign(worldNew.e, o.w.e); }
    }
    if (isObj(o.x) && phase !== 'end' && now - me.diedAt > 1500) { // this player was defeated
      me.diedAt = now; me.d++;
      const by = players.get(o.x.by); if (by && by !== me) by.k++;
      all({ t: 'kill', by: by && by !== me ? by.id : 0, a: by && by !== me ? by.name : String(o.x.n || '').slice(0, 20), v: me.id, b: me.name, l: Math.max(1, Math.min(21, o.x.l | 0)) });
      sendRoster();
    }
  });

  ws.on('close', () => { clearTimeout(joinTimer); if (me && players.get(me.id) === me) drop(me); });
}

function drop(p) {
  players.delete(p.id);
  if (p.token) gone.set(p.token, { k: p.k, d: p.d, tm: p.tm });
  all({ t: 'say', s: 'left', a: p.name });
  if (!players.size) { phase = 'wait'; host = 0; startAt = 0; match++; gone = new Map(); world = { e: {} }; worldNew = null; return; }
  sendRoster();
  if (host === p.id) pickHost();
}

setInterval(() => {
  if (!players.size) return;
  const now = Date.now();
  if (teams && phase === 'wait') {
    if (players.size >= MAX && side(0) !== side(1)) { balance(); sendPhase(); }
    const both = side(0) && side(1);
    if (!both) { if (startAt) { startAt = 0; sendPhase(); } }
    else if (players.size >= MAX || (startAt && now >= startAt)) startMatch();
    else if (!startAt) { startAt = now + FILL; sendPhase(); }
  }
  if (phase === 'play' && now >= endsAt) { phase = 'end'; endsAt = now + BREAK; sendPhase(); }
  else if (phase === 'end' && now >= endsAt) startMatch();
  if (phase !== 'end' && players.size > 1 && now - hostSeen > 2000) pickHost(host);
  const p = {}; let any = false;
  for (const q of players.values()) { if (!q.new && !q.fx.length) continue; any = true; p[q.id] = {}; if (q.new) p[q.id].d = q.new; if (q.fx.length) p[q.id].f = q.fx; q.new = null; q.fx = []; }
  const body = '{"t":"k","p":' + JSON.stringify(p) + (worldNew ? ',"w":' + JSON.stringify(worldNew) : '');
  if (worldNew) any = true; worldNew = null;
  for (const q of players.values()) {
    if (q.ws.bufferedAmount > 1e6) { q.ws.terminate(); continue; } // hopelessly behind
    if (any || q.q.length || q.hidden) send(q, body + (q.q.length ? ',"m":' + JSON.stringify(q.q) : '') + '}');
    q.q = [];
  }
}, TICK);

return { connect, status };
}
const rooms = Object.fromEntries(Object.entries(MODES).map(([k, m]) => [k, createRoom(k, m.max, m.teams)]));

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (url === '/status') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(Object.fromEntries(Object.entries(rooms).map(([k, m]) => [k, m.status()])))); }
  if (url === '/' || url === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Permissions-Policy': 'gamepad=(self)' }); return res.end(page); }
  res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
});

const wss = new WebSocketServer({
  server, path: '/play', maxPayload: 64 * 1024,
  perMessageDeflate: { threshold: 400, zlibDeflateOptions: { level: 1 } },
  verifyClient: ({ origin, req }) => { try { return !origin || new URL(origin).host === req.headers.host; } catch { return false; } }
});

wss.on('connection', (ws, req) => {
  let key = 'ffa'; try { key = new URL(req.url, 'http://x').searchParams.get('room') || 'ffa'; } catch {}
  (Object.hasOwn(rooms, key) ? rooms[key] : rooms.ffa).connect(ws);
});

setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 20e3);

server.listen(PORT, '0.0.0.0', () => console.log('Hydra Warriors is running on port ' + PORT));
