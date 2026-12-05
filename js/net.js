'use strict';
/* Rede: o anfitrião é a fonte da verdade; convidados conectam direto nele (WebRTC via PeerJS).
   Anfitrião -> convidado: welcome, state, people, chat, sys, pong, kicked, full, closed
   Convidado -> anfitrião: hello, chat, ping, sync */
SJ.PEER_OPTS = { debug: 0 };

SJ.Host = class {
  constructor(name, emit) {
    this.name = name; this.emit = emit; this.guests = new Map(); this.banned = new Set();
    this.peer = null; this.code = ''; this.tries = 0; this.closed = false; this.colorIdx = 1;
  }

  start(code) {
    this.reclaim = !!code; this.code = code || SJ.newCode();
    const peer = this.peer = new Peer(SJ.PREFIX + this.code, SJ.PEER_OPTS);
    peer.on('open', () => {
      this.tries = 0;
      if (!this.opened) { this.opened = true; this.emit('open', this.code); } else this.emit('net', 'ok');
    });
    peer.on('connection', c => this._accept(c));
    peer.on('disconnected', () => { if (this.closed || peer !== this.peer) return; this.emit('net', 'reconnecting'); setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500); });
    peer.on('error', e => {
      if (peer !== this.peer || this.closed) return;
      if (e.type === 'unavailable-id') {
        peer.destroy();
        // Recarregou a página: o servidor ainda guarda o código antigo por alguns segundos.
        if (this.reclaim && this.tries++ < 10) return setTimeout(() => this.start(this.code), 2500);
        if (this.tries++ < 6) return this.start();
        return this.emit('fail');
      }
      if (e.type === 'browser-incompatible') return this.emit('fail', 'browser');
      if (!this.opened) {
        if (this.tries++ >= 4) return this.emit('fail');
        peer.destroy(); return setTimeout(() => this.start(this.code), 2000);
      }
      if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) {
        this.emit('net', 'reconnecting');
        setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 3000);
      }
    });
    this._hb = this._hb || setInterval(() => this._heartbeat(), 4000);
  }

  _accept(conn) {
    if (this.closed) return conn.close();
    conn.on('open', () => {
      if (this.banned.has(conn.peer)) { conn.send({ t: 'kicked' }); return setTimeout(() => conn.close(), 300); }
      const old = this.guests.get(conn.peer);
      if (!old && this.guests.size >= SJ.MAX_GUESTS) { conn.send({ t: 'full' }); return setTimeout(() => conn.close(), 300); }
      if (old) { old.replaced = true; old.conn.close(); }
      const g = { id: conn.peer, conn, name: old ? old.name : '', color: old ? old.color : SJ.COLORS[this.colorIdx++ % SJ.COLORS.length], seen: Date.now(), msgLimit: SJ.limiter(40, 5000), chatLimit: SJ.limiter(5, 8000), warned: 0, rejoin: !!old };
      this.guests.set(conn.peer, g);
      conn.on('data', m => this._data(g, m));
      conn.on('close', () => this._drop(g));
      conn.on('error', () => this._drop(g));
    });
  }

  _drop(g) {
    if (this.guests.get(g.id) !== g) return;
    this.guests.delete(g.id);
    if (g.name && !g.replaced) this.emit('leave', g);
  }

  _data(g, m) {
    if (this.guests.get(g.id) !== g || !m || typeof m !== 'object' || typeof m.t !== 'string') return;
    g.seen = Date.now();
    if (!g.msgLimit()) { if (++g.warned > 60) g.conn.close(); return; }
    switch (m.t) {
      case 'ping': { const c = SJ.num(m.c, 0, 1e15); if (c !== null) g.conn.send({ t: 'pong', c, h: Date.now() }); break; }
      case 'hello': {
        const first = !g.name;
        g.name = this._unique(SJ.cleanName(m.name) || 'Convidado', g.id);
        g.conn.send({ t: 'welcome', id: g.id, name: g.name, color: g.color, host: this.name, code: this.code });
        this.emit(first && !g.rejoin ? 'join' : 'rejoin', g);
        break;
      }
      case 'chat': {
        if (!g.name) return;
        const text = SJ.cleanText(m.text, 300);
        if (!text) return;
        if (!g.chatLimit()) return g.conn.send({ t: 'sys', text: 'Calma! Você está mandando mensagens rápido demais.' });
        this.emit('chat', { id: g.id, name: g.name, color: g.color, text });
        break;
      }
      case 'sync': if (g.name) this.emit('sync', g); break;
    }
  }

  _unique(name, id) {
    const taken = new Set([this.name.toLowerCase(), ...[...this.guests.values()].filter(o => o.id !== id && o.name).map(o => o.name.toLowerCase())]);
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) { const n = name.slice(0, 20) + ' ' + i; if (!taken.has(n.toLowerCase())) return n; }
  }

  _heartbeat() {
    const now = Date.now();
    for (const g of this.guests.values()) if (now - g.seen > 16000) { g.conn.close(); this._drop(g); }
  }

  people() { return [{ id: 'host', name: this.name, color: SJ.COLORS[0], host: true }, ...[...this.guests.values()].filter(g => g.name).map(g => ({ id: g.id, name: g.name, color: g.color }))]; }
  send(id, m) { const g = this.guests.get(id); if (g && g.conn.open) g.conn.send(m); }
  broadcast(m, except) { for (const g of this.guests.values()) if (g.name && g.id !== except && g.conn.open) g.conn.send(m); }
  call(id, stream) { return this.peer && this.peer.open ? this.peer.call(id, stream) : null; }
  kick(id) {
    const g = this.guests.get(id); if (!g) return;
    this.banned.add(id); g.conn.send({ t: 'kicked' });
    setTimeout(() => g.conn.close(), 300); this.guests.delete(id); this.emit('kick', g);
  }
  close() {
    this.closed = true; clearInterval(this._hb);
    this.broadcast({ t: 'closed' });
    setTimeout(() => this.peer && this.peer.destroy(), 200);
  }
};

SJ.Guest = class {
  constructor(code, name, emit) {
    this.code = code; this.name = name; this.emit = emit;
    this.peer = null; this.conn = null; this.joined = false; this.stopped = false;
    this.attempt = 0; this.timer = 0; this.seen = 0; this.samples = []; this.offset = 0; this.rtt = 0;
  }

  start() {
    const peer = this.peer = new Peer(SJ.store.sget('sj-pid') || undefined, SJ.PEER_OPTS);
    peer.on('open', id => { SJ.store.sset('sj-pid', id); this._connect(); });
    peer.on('call', call => { call.answer(); call.on('stream', s => this.emit('stream', s)); call.on('close', () => this.emit('streamEnd', call)); this.emit('call', call); });
    peer.on('disconnected', () => { if (!this.stopped) setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500); });
    peer.on('error', e => {
      if (this.stopped) return;
      if (e.type === 'unavailable-id') { SJ.store.sset('sj-pid', null); peer.destroy(); return this.start(); }
      if (e.type === 'peer-unavailable') {
        if (!this.joined) { this.stop(); return this.emit('notfound'); }
        this.emit('net', 'hostgone'); return this._retry();
      }
      if (e.type === 'browser-incompatible') { this.stop(); return this.emit('fail', 'browser'); }
      this.emit('net', 'reconnecting'); this._retry();
    });
    this._wd = setInterval(() => this._watch(), 2000);
  }

  _connect() {
    if (this.stopped || !this.peer || this.peer.destroyed) return;
    if (this.peer.disconnected) { this.peer.reconnect(); return this._retry(); }
    if (this.conn) { this.conn.removeAllListeners && this.conn.removeAllListeners(); this.conn.close(); }
    const conn = this.conn = this.peer.connect(SJ.PREFIX + this.code, { reliable: true, serialization: 'json' });
    const openTimer = setTimeout(() => { if (conn === this.conn && !conn.open) this._retry(); }, 9000);
    conn.on('open', () => {
      clearTimeout(openTimer); this.attempt = 0; this.seen = Date.now();
      conn.send({ t: 'hello', name: this.name }); this._ping();
    });
    conn.on('data', m => { if (conn === this.conn) this._data(m); });
    conn.on('close', () => { if (conn === this.conn && !this.stopped) { this.emit('net', 'reconnecting'); this._retry(); } });
    conn.on('error', () => { if (conn === this.conn && !this.stopped) this._retry(); });
  }

  _retry() {
    if (this.stopped || this.timer) return;
    const wait = Math.min(1000 * 2 ** Math.min(this.attempt, 4), 12000);
    if (++this.attempt > 45) { this.stop(); return this.emit('lost'); }
    this.timer = setTimeout(() => { this.timer = 0; this._connect(); }, wait);
  }

  _watch() {
    if (this.stopped || !this.conn || !this.conn.open) return;
    if (Date.now() - this.seen > 8000) { this.emit('net', 'reconnecting'); this.conn.close(); this._retry(); return; }
    this._ping();
  }
  _ping() { if (this.conn && this.conn.open) this.conn.send({ t: 'ping', c: Date.now() }); }

  /* Relógio: usa as amostras de menor ida-e-volta para estimar a diferença com o relógio do anfitrião. */
  _pong(m) {
    const now = Date.now(), c = SJ.num(m.c, 0, 1e15), h = SJ.num(m.h, 0, 1e15);
    if (c === null || h === null || c > now) return;
    const rtt = now - c;
    this.samples.push({ rtt, off: h + rtt / 2 - now });
    if (this.samples.length > 10) this.samples.shift();
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
    this.offset = best.reduce((s, x) => s + x.off, 0) / best.length;
    this.rtt = rtt;
    this.emit('rtt', rtt);
  }
  hostNow() { return Date.now() + this.offset; }

  _data(m) {
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    this.seen = Date.now();
    switch (m.t) {
      case 'pong': this._pong(m); break;
      case 'welcome': {
        const first = !this.joined; this.joined = true;
        this.me = { id: String(m.id), name: SJ.cleanName(m.name) || this.name, color: typeof m.color === 'string' && /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : SJ.COLORS[1] };
        this.emit('welcome', { first, me: this.me, host: SJ.cleanName(m.host) || 'Anfitrião' });
        break;
      }
      case 'state': this.emit('state', m); break;
      case 'people': if (Array.isArray(m.list)) this.emit('people', m.list.slice(0, SJ.MAX_GUESTS + 1)); break;
      case 'chat': this.emit('chat', m); break;
      case 'sys': this.emit('sys', SJ.cleanText(m.text, 200)); break;
      case 'kicked': this.stop(); this.emit('kicked'); break;
      case 'full': this.stop(); this.emit('full'); break;
      case 'closed': this.emit('net', 'hostgone'); break;
    }
  }

  send(m) { if (this.conn && this.conn.open) this.conn.send(m); }
  stop() {
    this.stopped = true; clearTimeout(this.timer); clearInterval(this._wd);
    if (this.conn) this.conn.close();
    setTimeout(() => this.peer && this.peer.destroy(), 200);
  }
};
