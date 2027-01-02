// Hydra Warriors server: serves the game page and runs five matches side by side: free-for-all, arena 2v2 and 3v3, and Skirmish 2v2 and 3v3.
// It owns names, player slots, the match clock and the score, and passes everything else between players.
const http = require('http'), fs = require('fs'), path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MODES = { ffa: { max: 6, teams: false }, '2v2': { max: 4, teams: true }, '3v3': { max: 6, teams: true },
  lane2: { max: 4, teams: true, lane: true }, lane3: { max: 6, teams: true, lane: true } };
const COUNT = 3e3;                                          // countdown once everyone has locked in a character
const TO_PICK = 1500;                                       // a beat between everyone being ready and picking characters
const PICK = (Number(process.env.PICK_SECONDS) || 30) * 1e3; // time to pick a character
const VOTE = 30e3;                                          // how long a surrender vote stays open
const VOTE_GAP = (Number(process.env.SURRENDER_MINUTES) || 6) * 60e3; // each team can hold one vote this often
const MATCH = (Number(process.env.ARENA_MINUTES) || 15) * 60e3; // arena: when this runs out the highest level wins. Holding level 21 long enough wins sooner
const HOLD = (Number(process.env.HOLD_SECONDS) || 180) * 1e3; // how long you have to stay at level 21 without dying to win
const LANE = (Number(process.env.LANE_MINUTES) || 60000) * 60e3; // Skirmish has no time limit: it ends when a side loses its Titan or gives up
const BREAK = (Number(process.env.BREAK_SECONDS) || 15) * 1e3; // time on the results screen
const TICK = 50;                                            // updates go out 20 times a second

const page = fs.readFileSync(path.join(__dirname, 'index.html'));
const tag = '"' + crypto.createHash('sha1').update(page).digest('hex').slice(0, 20) + '"', small = { gzip: zlib.gzipSync(page, { level: 9 }) }; // a third of the size to download
zlib.brotliCompress(page, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }, (e, b) => { if (!e) small.br = b; });
function createRoom(key, MAX, teams, lane) {
const LENGTH = lane ? LANE : MATCH;
const players = new Map();                                  // id -> player
let gone = new Map();                                       // scores of people who dropped out of this match
let late = 0; // 1 when the clock decided the match
let phase = 'wait', endsAt = 0, match = 1, host = 0, hostSeen = 0;
let startAt = 0, win = null, champ = 0;                       // win: the winning side. champ: the player who reached level 21 first
let world = { e: {} }, worldNew = null;
let gaveUp = null, votes = [null, null], voteAt = [0, 0];     // surrender: which side gave up, open votes, and when a side may try again

const spent = () => phase === 'play' ? Math.max(0, LENGTH - left()) : 0; // how long this match has been going
const left = () => phase === 'wait' ? LENGTH : Math.max(0, endsAt - Date.now());
const status = () => ({ players: players.size, max: MAX, phase, left: left(), sides: teams ? [side(0), side(1)] : undefined });

const send = (p, o) => { if (p.ws.readyState === 1) p.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); };
const all = o => { const s = JSON.stringify(o); for (const p of players.values()) send(p, s); };
const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
// phases: wait (lobby) -> pick (characters) -> play -> end (results). in: this player is in the match. lk: their character is locked in
const roster = to => [...players.values()].map(p => ({ id: p.id, name: p.name, char: p.in || p === to || (teams && p.tm === to.tm) ? p.char : -1, k: p.k, d: p.d, tm: p.tm, rd: p.rd ? 1 : 0, in: p.in ? 1 : 0, lk: p.lk ? 1 : 0 })); // the other side's picks stay secret until the match starts
const sendRoster = () => { for (const p of players.values()) send(p, { t: 'ro', p: roster(p) }); };
const sendPhase = () => { for (const p of players.values()) send(p, { t: 'ph', phase, left: left(), el: spent(), champ, soon: startAt ? Math.max(0, startAt - Date.now()) : 0, match, win, out: late, len: LENGTH / 1000, ff: gaveUp, p: roster(p) }); };
const team = n => [...players.values()].filter(p => p.tm === n && p.in);
const taken = (me, c) => teams && [...players.values()].some(p => p !== me && p.tm === me.tm && p.char === c && (p.lk || p.in)); // one of each character on a team
const enough = () => teams ? side(0) > 0 && side(1) > 0 : players.size >= 2;
const allReady = () => enough() && [...players.values()].every(p => p.rd);
const side = n => [...players.values()].filter(p => p.tm === n).length;

const holders = () => phase === 'play' && !lane ? [...players.values()].filter(p => p.in && p.topAt).map(p => [p.id, Math.max(0, HOLD - (Date.now() - p.topAt))]) : []; // who is at level 21, and how long they still have to last
const rank = p => (Math.min(2, p.s.reb | 0)) * 100 + Math.max(1, Math.min(21, p.s.level | 0)); // climbs finished first, then the level on this one
const ahead = (a, b) => rank(b) - rank(a) || (a.topAt || Infinity) - (b.topAt || Infinity) || b.k - a.k || a.d - b.d || 0; // same level: who got to 21 first, then more kills, then fewer deaths
function timeUp() { // the arena clock ran out: the highest level wins, for their whole team
  const l = [...players.values()].filter(p => p.in).sort(ahead), a = l[0], b = l.find(p => p !== a && !(teams && a && p.tm === a.tm));
  late = 1; if (a && !(b && !ahead(a, b))) { champ = a.id; win = teams ? a.tm : null; }
}
const sendHolders = () => all({ t: 'top', h: holders() });

function cleanName(v) {
  let n = String(v || '').normalize('NFC').replace(/[^\p{L}\p{N} _.\-]/gu, '').replace(/\s+/g, ' ').trim();
  n = [...n].slice(0, 14).join('') || 'Warrior';
  const taken = new Set([...players.values()].map(p => p.name.toLowerCase()));
  if (!taken.has(n.toLowerCase())) return n;
  for (let i = 2; ; i++) { const m = [...n].slice(0, 12).join('') + ' ' + i; if (!taken.has(m.toLowerCase())) return m; }
}

// One player's browser runs the monsters. If it leaves, hides or stalls, someone else takes over.
function pickHost(not) {
  const now = Date.now(), list = [...players.values()].filter(p => p.in);
  const best = list.filter(p => p.id !== not && !p.hidden && now - p.seen < 1500)[0] || list.filter(p => p.id !== not)[0] || list[0];
  host = best ? best.id : 0; hostSeen = now; all({ t: 'host', id: host });
}

function balance() { // move the newest player over if one side has two more than the other
  while (Math.abs(side(0) - side(1)) > 1) { const big = side(0) > side(1) ? 0 : 1, m = [...players.values()].filter(p => p.tm === big);
    const one = m.filter(p => !p.picked).pop(); if (!one) break; one.tm = 1 - big; } // people who picked a team stay on it
}

function sendVote(n, over) { // only that team hears about it
  const v = votes[n]; for (const p of team(n)) send(p, { t: 'ff', on: v ? 1 : 0, n: v ? team(n).filter(q => v.yes.has(q.id)).length : 0, of: team(n).length, me: v && v.yes.has(p.id) ? 1 : 0, a: v ? v.by : '', left: v ? Math.max(0, v.ends - Date.now()) : 0, over: over || '' });
}
function countVote(n) { // everyone on the team has to agree
  const v = votes[n]; if (!v) return; const t = team(n);
  if (t.length && t.every(p => v.yes.has(p.id))) { votes = [null, null]; gaveUp = n; win = 1 - n; phase = 'end'; endsAt = Date.now() + BREAK; sendVote(n); sendVote(1 - n); sendPhase(); }
  else sendVote(n);
}
function endVote(n, why) { votes[n] = null; sendVote(n, why); }

function toWait() { // back to the lobby until everyone is ready
  phase = 'wait'; startAt = 0; champ = late = 0; win = gaveUp = null; votes = [null, null]; match++; gone = new Map(); world = { e: {} }; worldNew = null;
  for (const p of players.values()) { p.k = p.d = 0; p.in = p.lk = false; p.char = -1; p.s = {}; p.new = null; p.fx = []; p.q = []; p.topAt = 0; }
  host = 0; if (teams) balance(); sendPhase();
}

function toPick() { // everyone is ready: pick characters
  startAt = 0; champ = late = 0; win = gaveUp = null; votes = [null, null]; if (teams) balance();
  if (!enough()) { toWait(); return; }
  phase = 'pick'; endsAt = Date.now() + PICK; host = 0;
  for (const p of players.values()) { p.in = p.lk = false; p.char = -1; p.s = {}; p.new = null; p.fx = []; p.q = []; p.topAt = 0; }
  sendPhase();
}

function pickFor(p) { // out of time: take the one they were looking at, or any free one
  const free = [...Array(p.n).keys()].filter(c => !taken(p, c));
  if (p.char < 0 || taken(p, p.char)) p.char = free[Math.floor(Math.random() * free.length)] ?? 0;
  p.lk = true;
}

function startMatch() {
  startAt = 0; champ = late = 0; win = gaveUp = null; votes = [null, null]; voteAt = [0, 0];
  match++; gone = new Map(); world = { e: {} }; worldNew = null;
  for (const p of players.values()) { p.k = p.d = 0; p.rd = false; p.in = true; p.seen = Date.now(); p.s = {}; p.new = null; p.fx = []; p.q = []; p.topAt = 0; }
  phase = 'play'; endsAt = Date.now() + LENGTH; pickHost(); sendPhase();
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
      const want = teams && (o.team === 0 || o.team === 1) ? o.team : null;
      if (want !== null && side(want) >= MAX / 2) { ws.send(JSON.stringify({ t: 'side', n: want })); return; }
      let id = 1; while (players.has(id)) id++;
      const old = token && gone.get(token);
      me = { id, ws, token, name: cleanName(o.name), char: -1, n: Math.max(1, Math.min(99, o.chars | 0 || 15)), in: false, lk: false, tm: !teams ? 0 : want !== null ? want : old && side(old.tm) < MAX / 2 ? old.tm : side(1) < side(0) ? 1 : 0, picked: want !== null, k: old ? old.k : 0, d: old ? old.d : 0, s: {}, new: null, fx: [], q: [], hidden: false, seen: now, diedAt: 0, rd: false };
      players.set(id, me);
      if (old && old.in && (phase === 'play' || phase === 'end') && !taken(me, old.char)) { me.char = old.char; me.in = true; } // back in the match they dropped out of
      if (phase === 'pick') { startAt = 0; endsAt = Math.max(endsAt, now + PICK / 2); }
      if (!host && me.in) { host = id; hostSeen = now; }
      send(me, { t: 'in', id, mode: key, teams, lane: !!lane, win, out: late, len: LENGTH / 1000, ff: gaveUp, host, phase, left: left(), el: spent(), champ, hold: HOLD / 1000, top: holders(), match, name: me.name, back: !!old, p: roster(me), s: Object.fromEntries([...players.values()].filter(p => p !== me).map(p => [p.id, p.s])), w: world });
      if (phase === 'pick') sendPhase(); else sendRoster();
      if (votes[me.tm]) countVote(me.tm);
      all({ t: 'say', s: 'join', a: me.name });
      return;
    }
    if (!me || !players.has(me.id)) return;
    me.seen = now;
    if (o.t === 'hide') { me.hidden = !!o.h; if (me.hidden && host === me.id && players.size > 1) pickHost(me.id); return; }
    if (o.t === 'ready') { if ((phase === 'wait' || phase === 'end') && !me.rd) { me.rd = true; sendRoster(); } return; }
    if (o.t === 'pick') { // c: the character they are looking at, l: lock it in
      const c = o.c | 0; if (me.lk || me.in || c < 0 || c >= me.n || (phase !== 'pick' && phase !== 'play')) return;
      me.char = c;
      if (o.l && !taken(me, c)) { me.lk = true; if (phase === 'play') { me.in = true; me.s = {}; me.q = []; if (!host) pickHost(); } } // latecomers go straight in
      sendRoster(); return;
    }
    if (o.t === 'ff') { // surrender: the first one opens the vote, the rest agree or say no
      if (!teams || phase !== 'play' || !me.in) return; const v = votes[me.tm];
      if (o.no) { if (v) endVote(me.tm, me.name); return; }
      if (!v) { if (now < voteAt[me.tm]) { send(me, { t: 'ff', on: 0, wait: Math.ceil((voteAt[me.tm] - now) / 1000) }); return; } votes[me.tm] = { yes: new Set(), ends: now + VOTE, by: me.name }; voteAt[me.tm] = now + VOTE_GAP; }
      votes[me.tm].yes.add(me.id); countVote(me.tm); return;
    }
    if (o.t !== 's' || !me.in) return;
    if (isObj(o.d)) { Object.assign(me.s, o.d); me.new = Object.assign(me.new || {}, o.d); }
    if (Array.isArray(o.f)) for (const f of o.f.slice(0, 40)) if (me.fx.length < 120) me.fx.push(f);
    let quick = false;
    if (Array.isArray(o.m)) for (const m of o.m.slice(0, 80)) {
      if (!Array.isArray(m) || !isObj(m[1])) continue;
      if (m[0] === 0) { for (const p of players.values()) if (p !== me && p.in && p.q.length < 300) p.q.push([me.id, m[1]]); }
      else { const p = players.get(m[0]); if (p && p !== me && p.in && p.q.length < 300) p.q.push([me.id, m[1]]); }
      if (m[1].k === 'hit') quick = true;
    }
    if (quick) for (const p of players.values()) if (p.q.length && p !== me) { send(p, '{"t":"k","p":{},"m":' + JSON.stringify(p.q) + '}'); p.q = []; } // hits don't wait for the next update
    if (isObj(o.w) && host === me.id) {
      hostSeen = now; worldNew = worldNew || { e: {} };
      for (const k of ['h', 's', 'c']) if (o.w[k] !== undefined) world[k] = worldNew[k] = o.w[k];
      if (isObj(o.w.e)) { Object.assign(world.e, o.w.e); Object.assign(worldNew.e, o.w.e); }
    }
    if (!lane && phase === 'play' && (o.top === match) !== !!me.topAt) { me.topAt = me.topAt ? 0 : now; sendHolders(); } // reached level 21, or died and fell off it
    if (lane && (o.win === 0 || o.win === 1) && host === me.id && phase === 'play') { win = o.win; phase = 'end'; endsAt = now + BREAK; sendPhase(); }
    if (o.u && me.undoable && phase === 'play') { // a teammate brought them back: the kill and the death no longer count
      me.undoable = false; me.diedAt = 0; me.d = Math.max(0, me.d - 1);
      const by = players.get(me.lastBy); if (by) by.k = Math.max(0, by.k - 1);
      all({ t: 'unkill', by: by ? by.id : 0, v: me.id, b: me.name, l: me.lastL }); sendRoster();
    }
    if (isObj(o.x) && phase !== 'end' && now - me.diedAt > 1500) { // this player was defeated
      me.diedAt = now; me.d++;
      const by = players.get(o.x.by); if (by && by !== me) by.k++;
      me.lastBy = by && by !== me ? by.id : 0; me.lastL = Math.max(1, Math.min(21, o.x.l | 0)); me.undoable = true;
      all({ t: 'kill', by: by && by !== me ? by.id : 0, a: by && by !== me ? by.name : String(o.x.n || '').slice(0, 20), v: me.id, b: me.name, l: Math.max(1, Math.min(21, o.x.l | 0)) });
      sendRoster();
    }
  });

  ws.on('close', () => { clearTimeout(joinTimer); if (me && players.get(me.id) === me) drop(me); });
}

function drop(p) {
  players.delete(p.id);
  if (p.token) gone.set(p.token, { k: p.k, d: p.d, tm: p.tm, char: p.char, in: p.in });
  all({ t: 'say', s: 'left', a: p.name });
  if (!players.size) { phase = 'wait'; host = 0; startAt = 0; champ = late = 0; win = gaveUp = null; votes = [null, null]; match++; gone = new Map(); world = { e: {} }; worldNew = null; return; }
  if (phase === 'pick' && !enough()) { toWait(); return; } // they stay ready, so picking starts again once someone joins and readies up
  sendRoster(); if (p.topAt) sendHolders();
  if (host === p.id) pickHost();
  if (votes[p.tm]) { votes[p.tm].yes.delete(p.id); countVote(p.tm); }
}

setInterval(() => {
  if (!players.size) return;
  const now = Date.now();
  if (phase === 'wait') {
    if (!allReady()) { if (startAt) { startAt = 0; sendPhase(); } }
    else if (!startAt) { startAt = now + TO_PICK; sendPhase(); }
    else if (now >= startAt) toPick();
  } else if (phase === 'pick') {
    if (now >= endsAt && !startAt) for (const p of players.values()) if (!p.lk) pickFor(p);
    if (![...players.values()].every(p => p.lk)) { if (startAt) { startAt = 0; sendPhase(); } }
    else if (!startAt) { startAt = now + COUNT; sendPhase(); }
    else if (now >= startAt) startMatch();
  }
  for (const n of [0, 1]) if (votes[n] && now >= votes[n].ends) endVote(n, 'time');
  if (phase === 'play' && !lane) { // held level 21 long enough, and still connected
    const top = [...players.values()].filter(p => p.in && p.topAt && now - p.topAt >= HOLD && now - p.seen < 3000).sort((a, b) => a.topAt - b.topAt)[0];
    if (top) { champ = top.id; win = teams ? top.tm : null; votes = [null, null]; phase = 'end'; endsAt = now + BREAK; sendPhase(); }
  }
  if (phase === 'play' && now >= endsAt) { if (!lane) timeUp(); phase = 'end'; votes = [null, null]; endsAt = now + BREAK; sendPhase(); }
  else if (phase === 'end') { if (allReady()) toPick(); else if (now >= endsAt) toWait(); }
  if (phase === 'play' && players.size > 1 && now - hostSeen > 2000) pickHost(host);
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
const rooms = Object.fromEntries(Object.entries(MODES).map(([k, m]) => [k, createRoom(k, m.max, m.teams, m.lane)]));

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (url === '/status') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(Object.fromEntries(Object.entries(rooms).map(([k, m]) => [k, m.status()])))); }
  if (url === '/' || url === '/index.html') {
    const h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Permissions-Policy': 'gamepad=(self)', ETag: tag, Vary: 'Accept-Encoding' }, ok = String(req.headers['accept-encoding'] || ''), had = String(req.headers['if-none-match'] || '');
    if (had.includes(tag)) { res.writeHead(304, h); return res.end(); } // they already have this version
    const how = /\bbr\b/.test(ok) && small.br ? 'br' : /\bgzip\b/.test(ok) ? 'gzip' : ''; if (how) h['Content-Encoding'] = how;
    res.writeHead(200, h); return res.end(how ? small[how] : page);
  }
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
