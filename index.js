// Kanca Nişancı Arena - Colyseus sunucusu (Faz 1: otoriter süre/bayrak/skor + doğrulanmış olay aktarımı)
const http = require('http');
const fs = require('fs'), path = require('path');
const { Server, Room } = require('colyseus');
const { WebSocketTransport } = require('@colyseus/ws-transport');

const PORT = +process.env.PORT || 2567;
const ROUND_MS = 6 * 60 * 1000, CTF_WIN = 8, TEAM_NAME = ['MAVİ', 'KIRMIZI'];
const NUM = ['x', 'y', 'z', 'r', 'p', 'hp', 'al', 'k', 'd', 'ks', 'sl', 'c', 't'];
const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v)) ? Math.max(lo, Math.min(hi, v)) : null;

class Arena extends Room {
  onCreate() {
    this.maxClients = 16;
    this.players = new Map();          // sessionId -> durum
    this.scores = [0, 0];
    this.flags = [{ s: 0, c: '' }, { s: 0, c: '' }];
    this.endAt = Date.now() + ROUND_MS;
    this.lastFinish = 0; this.dirty = false; this.metaT = 0;
    this.onMessage('st', (c, m) => this.onState(c, m));
    this.onMessage('ev', (c, m) => this.onEvent(c, m));
    this.onMessage('flag', (c, m) => {
      const i = m && m.i, v = m && m.v; if ((i !== 0 && i !== 1) || !v || ![0, 1, 2].includes(v.s)) return;
      this.flags[i] = v.s === 1 ? { s: 1, c: c.sessionId } : v.s === 2 ? { s: 2, c: '', x: num(v.x, -3000, 3000) || 0, y: num(v.y, -50, 3000) || 0, z: num(v.z, -3000, 3000) || 0 } : { s: 0, c: '' };
      this.sendMeta();
    });
    this.onMessage('cap', (c, m) => {
      const tm = m && m.tm; if (tm !== 0 && tm !== 1) return;
      if (++this.scores[tm] >= CTF_WIN) this.finishRound(TEAM_NAME[tm] + ' takım', tm); else this.sendMeta();
    });
    this.onMessage('finish', (c, m) => { if (Date.now() - this.lastFinish > 3000) this.finishRound(String(m && m.w || '').slice(0, 16), (m && m.wt) | 0); });
    this.setSimulationInterval(() => this.tick(), 50);
  }
  onJoin(client, opts) {
    const p = { n: String(opts && opts.name || 'Oyuncu').replace(/[<>]/g, '').slice(0, 12), t: -1, c: 0, x: 0, y: 0, z: 0, r: 0, p: 0, hp: 150, al: 0, k: 0, d: 0, ks: 0, sl: 0, hk: 0, evN: 0, evT: 0 };
    if (opts && typeof opts.skin === 'number') p.c = opts.skin;
    this.players.set(client.sessionId, p); this.dirty = true;
    client.send('meta', this.meta());
  }
  onLeave(client) {
    this.players.delete(client.sessionId);
    this.flags.forEach((f, i) => { if (f.s === 1 && f.c === client.sessionId) this.flags[i] = { s: 0, c: '' }; });
    this.dirty = true; this.sendMeta();
  }
  onState(c, m) {
    const p = this.players.get(c.sessionId); if (!p || !m) return;
    for (const k of NUM) if (m[k] !== undefined) { const v = num(m[k], k === 'c' ? 0 : -1e4, k === 'c' ? 0xffffff : 1e4); if (v !== null) p[k] = v; }
    if (typeof m.n === 'string') p.n = m.n.replace(/[<>]/g, '').slice(0, 12);
    p.hk = Array.isArray(m.hk) && m.hk.length === 3 && m.hk.every(Number.isFinite) ? m.hk.slice(0, 3) : 0;
    p.hp = Math.max(0, Math.min(150, p.hp)); this.dirty = true;
  }
  onEvent(c, m) {
    const p = this.players.get(c.sessionId); if (!p || !m || typeof m.t !== 'string') return;
    const now = Date.now(); if (now - p.evT > 1000) { p.evT = now; p.evN = 0; } if (++p.evN > 30) return;   // hız sınırı
    if (m.t === 'hit') {
      if (!this.players.has(m.to) || m.to === c.sessionId) return;
      this.broadcast('ev', { t: 'hit', f: c.sessionId, fn: p.n, to: m.to, d: Math.min(9999, Math.max(0, +m.d || 0)), z: ['h', 'b', 'l'].includes(m.z) ? m.z : 'b', w: String(m.w || '').slice(0, 20), kx: num(m.kx, -60, 60) || 0, ky: num(m.ky, -60, 60) || 0, kz: num(m.kz, -60, 60) || 0 });
    } else if (m.t === 'shot') {
      if (!Array.isArray(m.o) || !Array.isArray(m.e)) return;
      this.broadcast('ev', { t: 'shot', f: c.sessionId, o: m.o.slice(0, 3).map(Number), e: m.e.slice(0, 3).map(Number) });
    } else if (m.t === 'kill') {
      const k = this.players.has(m.k) ? m.k : '';
      this.broadcast('ev', { t: 'kill', k, kn: k ? this.players.get(k).n : '', v: c.sessionId, vn: p.n, w: String(m.w || '').slice(0, 20), z: m.z === 'h' ? 'h' : m.z === 'b' ? 'b' : '' });
    } else if (m.t === 'flag') {
      this.broadcast('ev', { t: 'flag', n: p.n, m: String(m.m || '').slice(0, 30), tm: m.tm === 1 ? 1 : 0 });
    }
  }
  finishRound(w, wt) {
    this.lastFinish = Date.now(); this.endAt = this.lastFinish + ROUND_MS;
    this.scores = [0, 0]; this.flags = [{ s: 0, c: '' }, { s: 0, c: '' }];
    for (const p of this.players.values()) { p.k = 0; p.d = 0; }
    this.broadcast('ev', { t: 'round', w, wt }); this.sendMeta(); this.dirty = true;
  }
  meta() { return { now: Date.now(), endAt: this.endAt, flags: this.flags, scores: this.scores }; }
  sendMeta() { this.broadcast('meta', this.meta()); }
  tick() {
    const now = Date.now();
    if (now >= this.endAt) {
      let w = '', wt = -1, best = 0;
      if (this.scores[0] !== this.scores[1]) { wt = this.scores[0] > this.scores[1] ? 0 : 1; w = TEAM_NAME[wt] + ' takım'; }
      else for (const p of this.players.values()) if (p.k > best) { best = p.k; w = p.n; }
      this.finishRound(w, wt);
    }
    if (now - this.metaT > 2000) { this.metaT = now; this.sendMeta(); }
    if (!this.dirty) return; this.dirty = false;
    const snap = {}; for (const [id, p] of this.players) snap[id] = { n: p.n, t: p.t, c: p.c, x: p.x, y: p.y, z: p.z, r: p.r, p: p.p, hp: p.hp, al: p.al, k: p.k, d: p.d, ks: p.ks, sl: p.sl, hk: p.hk };
    this.broadcast('snap', snap);
  }
}

const PAGE = path.join(__dirname, 'index.html');
let CLIENT_LIB = null;   // bağlantı kütüphanesini sunucu kendisi verir (unpkg'ye bağımlı değil)
try { const pk = require.resolve('colyseus.js/package.json'); CLIENT_LIB = fs.readFileSync(path.join(path.dirname(pk), 'dist', 'colyseus.js')); } catch (e) { console.log('colyseus.js istemci dosyası bulunamadı:', e.message); }
const httpServer = http.createServer((req, res) => {   // oyunu da aynı adresten sun: tek link yeter
  const url = (req.url || '/').split('?')[0];
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url === '/colyseus.js') {
    if (!CLIENT_LIB) { res.writeHead(500); return res.end('colyseus.js yok'); }
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' }); return res.end(CLIENT_LIB);
  }
  fs.readFile(PAGE, (err, buf) => { if (err) { res.writeHead(404); return res.end('index.html yok'); } res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(buf); });
});
const gameServer = new Server({ transport: new WebSocketTransport({ server: httpServer }) });
gameServer.define('arena', Arena).filterBy(['room']);
gameServer.listen(PORT).then(() => console.log('Sunucu hazır: ws://localhost:' + PORT));
