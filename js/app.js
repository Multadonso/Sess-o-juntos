'use strict';
/* Interface e regras da sala. O anfitrião manda o estado; convidados projetam o tempo com o relógio sincronizado. */
(() => {
const { $, store, fmt } = SJ;
const vid = $('#vid');
const S = {
  role: null, net: null, code: '', me: null, hostName: '',
  src: null, key: '',
  wantPlay: false, seq: 0, hs: Math.random().toString(36).slice(2, 10), stream: null, calls: new Map(), chatBuf: [],
  target: null, lastSeq: -1, lastHs: '', cool: 0, blocked: false, pendingStream: null,
  people: [], sessionHist: [], dragging: false, unread: 0
};
const vol = Object.assign({ v: 80, m: false }, store.get('sj-vol', {}));

/* ---------- avisos ---------- */
function toast(text) {
  const el = document.createElement('div'); el.className = 'toast'; el.textContent = text;
  const box = $('#toasts'); box.appendChild(el);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => el.remove(), 2600);
}
let flashT = 0;
function flash(text) {
  const f = $('#flash'); f.firstElementChild.textContent = text; f.classList.add('on');
  clearTimeout(flashT); flashT = setTimeout(() => f.classList.remove('on'), 2200);
}
function ask(title, text, ok) {
  return new Promise(res => {
    const m = document.createElement('div'); m.id = 'modal';
    m.innerHTML = '<div class="card" role="dialog" aria-modal="true"><h2></h2><p class="muted" style="margin:0"></p><div class="row" style="justify-content:flex-end"><button class="btn ghost" type="button">Cancelar</button><button class="btn" type="button"></button></div></div>';
    m.querySelector('h2').textContent = title; m.querySelector('p').textContent = text;
    const [no, yes] = m.querySelectorAll('button'); yes.textContent = ok;
    const done = v => { m.remove(); document.removeEventListener('keydown', esc); res(v); };
    const esc = e => { if (e.key === 'Escape') done(false); };
    no.onclick = () => done(false); yes.onclick = () => done(true);
    m.onclick = e => { if (e.target === m) done(false); };
    document.addEventListener('keydown', esc);
    document.body.appendChild(m); yes.focus();
  });
}

/* ---------- player ---------- */
const player = new SJ.Player(vid, 'yt', (ev, data) => onPlayer(ev, data));
player.setVolume(vol.v, vol.m);

function onPlayer(ev, data) {
  if (ev === 'buffering') $('#spinner').classList.remove('hide');
  if (['ready', 'play', 'pause', 'ended', 'seeked'].includes(ev)) $('#spinner').classList.add('hide');
  if (ev === 'error') {
    $('#spinner').classList.add('hide');
    const k = S.src && S.src.kind;
    const msg = k === 'yt' ? 'O dono deste vídeo não permite que ele toque fora do YouTube.' : SJ.KIND_LABEL[k] && !['url', 'file'].includes(k) ? 'Este vídeo do ' + SJ.KIND_LABEL[k] + ' não pode ser tocado aqui (pode ser privado ou bloqueado para outros sites).' : S.src && /drive\.usercontent/.test(S.src.url || '') ? 'Não foi possível abrir o vídeo do Drive. Confira se ele está compartilhado como "Qualquer pessoa com o link".' : 'Não foi possível abrir este vídeo. O link precisa apontar direto para um arquivo de vídeo.';
    if (S.role === 'host') { $('#err-p').textContent = msg; } else flash(msg);
    return;
  }
  if (ev === 'blocked') {
    if (S.role === 'guest') { S.blocked = true; $('#tap').classList.remove('hide'); }
    else { S.wantPlay = false; hostSend(null); toast('O navegador bloqueou o som automático. Aperte tocar.'); }
    return;
  }
  if (ev === 'title' && S.role === 'host' && S.src && !['url', 'file'].includes(S.src.kind) && typeof data === 'string' && S.src.title !== data) {
    S.src.title = SJ.cleanText(data, 140); setNow(); addHist(S.src); hostSend(null); return;
  }
  if (S.role === 'host') {
    if (ev === 'ready' && S.src && S.src.kind === 'file' && !S.stream) startStream();
    if (ev === 'play') S.wantPlay = true;
    if (ev === 'pause' && !player.ended && !player.buffering) S.wantPlay = false;
    if (ev === 'ended') S.wantPlay = false;
    if (['play', 'pause', 'ended', 'buffering', 'ready', 'seeked'].includes(ev)) hostSend(null);
  } else if (S.role === 'guest' && (ev === 'ready' || ev === 'play' || ev === 'pause')) correct(false);
}

/* ---------- anfitrião ---------- */
const pubSrc = () => SJ.pubSrc(S.src);
function stateMsg(act) {
  const ended = player.ended;
  return {
    t: 'state', hs: S.hs, seq: ++S.seq, src: pubSrc(),
    playing: !!S.src && S.wantPlay && !ended, buf: player.buffering && player.kind !== 'local',
    time: player.time(), dur: player.duration(), at: Date.now(),
    act: act || null, by: act ? S.me.name : null
  };
}
function hostSend(act, only) {
  if (S.role !== 'host' || !S.net) return;
  const m = stateMsg(act);
  only ? S.net.send(only, m) : S.net.broadcast(m);
  if (act) markAct(act, S.me.name);
  saveHostState();
}
function saveHostState() {
  if (S.src && S.src.kind !== 'file') store.sset('sj-hstate', { src: pubSrc(), time: player.time() });
  else store.sset('sj-hstate', null);
}
function hostLoad(src, start = 0) {
  $('#err-p').textContent = '';
  stopStream();
  S.src = src; S.key = SJ.srcKey(src); S.wantPlay = true;
  player.load(src, { start, autoplay: true });
  setNow(); if (src.kind !== 'file') addHist(src);
  hostSend('load');
}
function hostToggle() {
  if (S.role !== 'host' || !S.src) return;
  if (S.wantPlay && !player.ended) { S.wantPlay = false; player.pause(); hostSend('pause'); }
  else { if (player.ended) player.seek(0); S.wantPlay = true; player.play(); hostSend('play'); }
}
function hostSeek(t) {
  if (S.role !== 'host' || !S.src) return;
  const d = player.duration(); t = Math.max(0, d ? Math.min(t, d - 0.5) : t);
  player.seek(t); setTimeout(() => hostSend('seek'), 60);
}
function startStream() {
  const st = player.captureStream();
  if (!st) { $('#err-p').textContent = 'Este navegador não transmite arquivos. Use Chrome ou Edge no computador.'; return; }
  S.stream = st;
  for (const p of S.people) if (!p.host) callGuest(p.id);
}
function callGuest(id) {
  if (!S.stream || !S.src || S.src.kind !== 'file') return;
  const old = S.calls.get(id); if (old) old.close();
  const c = S.net.call(id, S.stream); if (c) { S.calls.set(id, c); c.on('close', () => { if (S.calls.get(id) === c) S.calls.delete(id); }); }
}
function stopStream() {
  for (const c of S.calls.values()) c.close();
  S.calls.clear(); S.stream = null;
}

function startHost(name, code) {
  S.role = 'host'; S.me = { id: 'host', name, color: SJ.COLORS[0] }; S.hostName = name;
  const net = S.net = new SJ.Host(name, (ev, d) => {
    switch (ev) {
      case 'open':
        S.code = d; store.sset('sj-sess', { role: 'host', code: d, name });
        enterRoom(); setNet('ok'); refreshPeople(); restoreHostState();
        break;
      case 'fail':
        $('#btn-create').disabled = false;
        $('#err-c').textContent = d === 'browser' ? 'Seu navegador não é compatível. Use Chrome, Edge, Firefox ou Safari atualizados.' : 'Não foi possível criar a sala. Verifique sua internet e tente de novo.';
        if (!$('#room').classList.contains('hide')) { setNet('bad'); toast('Sem conexão com o servidor de salas'); }
        break;
      case 'net': setNet(d === 'ok' ? 'ok' : 'warn'); break;
      case 'join': case 'rejoin':
        net.send(d.id, { t: 'people', list: net.people() });
        if (ev === 'join') for (const c of S.chatBuf) net.send(d.id, c);
        hostSend(null, d.id); refreshPeople(); callGuest(d.id);
        if (ev === 'join') { sys(d.name + ' entrou na sala', true, d.id); toast(d.name + ' entrou'); }
        break;
      case 'leave': case 'kick':
        { const c = S.calls.get(d.id); if (c) { c.close(); S.calls.delete(d.id); } }
        refreshPeople(); sys(d.name + (ev === 'kick' ? ' foi removido da sala' : ' saiu da sala'), true);
        break;
      case 'chat': chatOut(d); break;
      case 'sync': hostSend(null, d.id); break;
    }
  });
  net.start(code);
}
function refreshPeople() { S.people = S.net.people(); renderPeople(); S.net.broadcast({ t: 'people', list: S.people }); }
function chatOut(d) {
  const m = { t: 'chat', id: d.id, name: d.name, color: d.color, text: d.text, host: d.id === 'host', ts: Date.now() };
  S.chatBuf.push(m); if (S.chatBuf.length > 30) S.chatBuf.shift();
  addMsg(m); S.net.broadcast(m);
}
function restoreHostState() {
  const h = store.sget('sj-hstate'); if (!h) return;
  const src = SJ.validSrc(h.src); if (!src) return;
  S.src = src; S.key = SJ.srcKey(src); S.wantPlay = false;
  player.load(src, { start: SJ.num(h.time, 0, 1e6) || 0, autoplay: false });
  setNow(); toast('Sala restaurada. Aperte tocar para continuar.');
  setTimeout(() => hostSend(null), 1500);
}

/* ---------- convidado ---------- */
function startGuest(code, name) {
  S.role = 'guest';
  const net = S.net = new SJ.Guest(code, name, (ev, d) => {
    switch (ev) {
      case 'welcome':
        S.me = d.me; S.hostName = d.host; S.code = code;
        store.sset('sj-sess', { role: 'guest', code, name: d.me.name });
        if (d.first) { enterRoom(); sys('Você entrou na sala de ' + d.host); } else { sys('Conexão restabelecida'); net.send({ t: 'sync' }); }
        setNet('ok');
        break;
      case 'state': onState(d); break;
      case 'people': S.people = d.map(p => ({ id: String(p && p.id).slice(0, 64), name: SJ.cleanName(p && p.name) || 'Convidado', color: p && /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '#888888', host: !!(p && p.host) })); renderPeople(); break;
      case 'chat': {
        const text = SJ.cleanText(d.text, 300); if (!text) return;
        addMsg({ id: String(d.id).slice(0, 64), name: SJ.cleanName(d.name) || '?', color: /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#888888', text, host: !!d.host });
        break;
      }
      case 'sys': if (d) sys(d); break;
      case 'stream': S.pendingStream = d; if (S.src && S.src.kind === 'file') player.setStream(d); break;
      case 'rtt': setNet('ok', d); break;
      case 'net': setNet(d === 'hostgone' ? 'bad' : 'warn', null, d); break;
      case 'notfound': backHome('j', 'Sala não encontrada. Confira o código ou peça um novo link.'); break;
      case 'full': backHome('j', 'Essa sala está cheia (limite de ' + (SJ.MAX_GUESTS + 1) + ' pessoas).'); break;
      case 'kicked': backHome('j', 'Você foi removido da sala pelo anfitrião.'); break;
      case 'lost': backHome('j', 'A conexão com a sala foi perdida. Tente entrar de novo.'); break;
      case 'fail': backHome('j', 'Seu navegador não é compatível. Use Chrome, Edge, Firefox ou Safari atualizados.'); break;
    }
  });
  net.start();
}

function onState(m) {
  const src = SJ.validSrc(m.src);
  const seq = SJ.num(m.seq, 0, 1e12), time = SJ.num(m.time, 0, 1e7), at = SJ.num(m.at, 0, 1e15);
  if (src === undefined || seq === null || time === null || at === null || typeof m.hs !== 'string') return;
  if (m.hs === S.lastHs && seq <= S.lastSeq) return;
  S.lastHs = m.hs; S.lastSeq = seq;
  const playing = !!m.playing && !!src;
  S.target = { time, at, playing, adv: playing && !m.buf, dur: SJ.num(m.dur, 0, 1e7) || 0 };
  const key = SJ.srcKey(src);
  if (key !== S.key) {
    S.src = src; S.key = key; S.cool = 0;
    if (src && src.kind === 'file') S.pendingStream = null;
    if (src && src.kind === 'file') { player.load(src); if (S.pendingStream) player.setStream(S.pendingStream); }
    else player.load(src, { start: project(), autoplay: playing && !S.blocked });
    if (src) { S.sessionHist = [src, ...S.sessionHist.filter(x => SJ.srcKey(x) !== key)].slice(0, 15); renderHist(); }
    setNow();
  } else if (src && S.src.title !== src.title) { S.src.title = src.title; setNow(); renderHist(); }
  const act = ['play', 'pause', 'seek', 'load'].includes(m.act) ? m.act : null;
  if (act) markAct(act, SJ.cleanName(m.by) || S.hostName);
  correct(!!act);
}
function project() {
  const t = S.target; if (!t) return 0;
  let p = t.time + (t.adv ? Math.max(0, S.net.hostNow() - t.at) / 1000 : 0);
  if (t.dur) p = Math.min(p, t.dur);
  return p;
}
/* Correção contínua: pequenas diferenças ajustam a velocidade (vídeo direto); grandes fazem salto. */
function correct(force) {
  const t = S.target;
  if (S.role !== 'guest' || !t || !S.src || S.src.kind === 'file' || S.blocked || !player.ready()) return;
  if (t.playing && !player.isPlaying() && !player.buffering) player.play();
  if (!t.playing && (player.isPlaying() || player.buffering)) player.pause();
  const target = project(), diff = target - player.time(), now = Date.now();
  if (player.kind !== 'url' && player.kind !== 'local') {
    if (Math.abs(diff) > (t.playing ? 0.7 : 0.3) && (force || now > S.cool)) { player.seek(target + (t.adv ? 0.25 : 0)); S.cool = now + 2500; }
    return;
  }
  if (Math.abs(diff) > 1.2 || (!t.playing && Math.abs(diff) > 0.3)) {
    if (force || now > S.cool) { player.rate(1); player.seek(target + (t.adv ? 0.1 : 0)); S.cool = now + 1500; }
  } else if (t.adv && Math.abs(diff) > 0.06) player.rate(1 + Math.max(-0.1, Math.min(0.1, diff * 0.5)));
  else player.rate(1);
}

/* ---------- interface ---------- */
const ACT = { play: 'deu play', pause: 'pausou', seek: 'mudou o tempo', load: 'trocou o vídeo' };
function markAct(act, by) {
  flash(by + ' ' + ACT[act]);
  const p = $('#now-by'); p.hidden = false; p.textContent = (act === 'pause' ? 'Pausado' : act === 'play' ? 'Retomado' : act === 'seek' ? 'Tempo alterado' : 'Escolhido') + ' por ' + by;
}
function setNow() {
  $('#now-title').textContent = S.src ? S.src.title : 'Nenhum vídeo ainda';
  $('#empty').classList.toggle('hide', !!S.src);
  if (S.src && S.src.kind === 'file' && S.role === 'guest') $('#now-title').textContent = S.src.title + ' (transmissão ao vivo)';
}
function setNet(level, rtt, why) {
  const dot = $('#net-dot'); dot.className = 'dot' + (level === 'ok' ? ' ok' : level === 'bad' ? ' bad' : '');
  let t = level === 'ok' ? 'Conectado' : level === 'bad' ? (why === 'hostgone' ? 'Anfitrião desconectado' : 'Sem conexão') : 'Reconectando…';
  if (level === 'ok' && S.role === 'host') t = 'Sala aberta';
  if (level === 'ok' && typeof rtt === 'number') t = 'Conectado · ' + Math.round(rtt) + ' ms';
  $('#net-txt').textContent = t;
}
function avatar(p) {
  const a = document.createElement('span'); a.className = 'av'; a.style.background = p.color;
  a.textContent = (p.name.trim()[0] || '?').toUpperCase(); return a;
}
function renderPeople() {
  const ul = $('#people'), myId = S.role === 'host' ? 'host' : S.me && S.me.id;
  ul.replaceChildren(...S.people.map(p => {
    const li = document.createElement('li'); li.className = 'person';
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = p.name;
    li.append(avatar(p), nm);
    if (p.host) { const tg = document.createElement('span'); tg.className = 'tag'; tg.textContent = 'Anfitrião'; li.append(tg); }
    if (p.id === myId) { const me = document.createElement('span'); me.className = 'me'; me.textContent = 'você'; li.append(me); }
    if (S.role === 'host' && !p.host) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost sm icon'; b.setAttribute('aria-label', 'Remover ' + p.name);
      b.innerHTML = '<svg class="ic"><use href="#i-x"/></svg>';
      b.onclick = async () => { if (await ask('Remover ' + p.name + '?', 'A pessoa sai da sala e não consegue voltar nesta sessão.', 'Remover')) S.net.kick(p.id); };
      li.append(b);
    }
    return li;
  }));
  $('#count').textContent = S.people.length;
}
function trimLog(log) { while (log.children.length > 200) log.firstChild.remove(); }
function stickBottom(log, fn) { const near = log.parentElement.scrollHeight - log.parentElement.scrollTop - log.parentElement.clientHeight < 80; fn(); trimLog(log); if (near) log.parentElement.scrollTop = log.parentElement.scrollHeight; }
function addMsg(m) {
  const log = $('#chatlog');
  stickBottom(log, () => {
    const d = document.createElement('div'); d.className = 'msg' + (S.me && m.id === S.me.id ? ' me' : '');
    const b = document.createElement('b'); b.style.color = m.color;
    b.append(document.createTextNode(m.name));
    if (m.host) { const tg = document.createElement('span'); tg.className = 'tag'; tg.textContent = 'Anfitrião'; b.append(tg); }
    const p = document.createElement('p'); p.textContent = m.text;
    d.append(b, p); log.appendChild(d);
  });
  bumpUnread();
}
function sys(text, broadcast, except) {
  const log = $('#chatlog');
  stickBottom(log, () => { const d = document.createElement('div'); d.className = 'sys'; d.textContent = text; log.appendChild(d); });
  if (broadcast && S.role === 'host') S.net.broadcast({ t: 'sys', text }, except);
}
function bumpUnread() {
  if ($('#p-chat').classList.contains('on')) return;
  S.unread++; const tab = document.querySelector('[data-pane=p-chat]'); tab.textContent = 'Chat (' + S.unread + ')';
}

function addHist(src) {
  if (!src || src.kind === 'file') return;
  const key = SJ.srcKey(src);
  const list = [Object.assign(pubSrcOf(src), { at: Date.now() }), ...store.get('sj-hist', []).filter(x => SJ.srcKey(x) !== key)].slice(0, 15);
  store.set('sj-hist', list); renderHist();
}
const pubSrcOf = SJ.pubSrc;
function renderHist() {
  const ul = $('#hist');
  const list = S.role === 'host' ? store.get('sj-hist', []).map(SJ.validSrc).filter(Boolean) : S.sessionHist;
  if (!list.length) { ul.innerHTML = '<li class="empty" style="background:none">Os vídeos que passarem na sala aparecem aqui.</li>'; return; }
  ul.replaceChildren(...list.map(s => {
    const li = document.createElement('li');
    const t = document.createElement('span'); t.className = 't'; t.textContent = s.title;
    const k = document.createElement('span'); k.className = 'k'; k.textContent = SJ.KIND_LABEL[s.kind] || 'Link';
    li.append(t, k);
    if (S.role === 'host') { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sm'; b.textContent = 'Passar'; b.onclick = () => hostLoad(s); li.append(b); }
    return li;
  }));
}

function enterRoom() {
  document.body.classList.toggle('is-host', S.role === 'host');
  $('#home').classList.add('hide'); $('#room').classList.remove('hide');
  $('#r-code').textContent = S.code;
  const r = $('#role'); r.textContent = S.role === 'host' ? 'Você é o anfitrião' : S.me.name; r.classList.toggle('host', S.role === 'host');
  if (S.role === 'guest') r.style.boxShadow = 'inset 3px 0 0 ' + S.me.color;
  $('#empty-msg').textContent = S.role === 'host' ? 'Cole um link ou escolha um arquivo abaixo para começar.' : 'Esperando ' + S.hostName + ' escolher um vídeo.';
  $('#seek').disabled = S.role !== 'host';
  $('#vol').value = vol.v; paintRange($('#vol'), vol.v / 100); setMuteIcon();
  try { history.replaceState(null, '', location.pathname + '?sala=' + S.code); } catch (e) {}
  document.title = 'Sala ' + S.code + ' · Sessão Juntos';
  renderHist();
}
function backHome(which, err) {
  if (S.net) { S.role === 'host' ? S.net.close() : S.net.stop(); }
  store.sset('sj-sess', null); store.sset('sj-hstate', null);
  try { history.replaceState(null, '', location.pathname + (which === 'j' && S.code ? '?sala=' + S.code : '')); } catch (e) {}
  if (err) store.sset('sj-err', err);
  location.reload();
}
function paintRange(el, frac) { el.style.setProperty('--p', Math.max(0, Math.min(1, frac || 0)) * 100 + '%'); }
function setMuteIcon() { $('#mute use').setAttribute('href', vol.m || vol.v === 0 ? '#i-mute' : '#i-vol'); }

/* laço de tela: só quando a aba está visível */
setInterval(() => {
  if (document.hidden || !S.role) return;
  const live = S.role === 'guest' && S.src && S.src.kind === 'file';
  const d = live ? (S.target && S.target.dur) || 0 : player.duration() || (S.target && S.target.dur) || 0;
  const t = live ? project() : player.time();
  const playing = S.role === 'host' ? S.wantPlay && !player.ended : !!(S.target && S.target.playing);
  if (!S.dragging) { $('#seek').value = d ? Math.round(t / d * 1000) : 0; paintRange($('#seek'), d ? t / d : 0); $('#t-cur').textContent = fmt(t); }
  $('#t-dur').textContent = fmt(d);
  const icon = playing ? '#i-pause' : '#i-play', use = $('#play use');
  if (use.getAttribute('href') !== icon) { use.setAttribute('href', icon); $('#play').setAttribute('aria-label', playing ? 'Pausar' : 'Tocar'); $('#play svg').style.fill = playing ? 'none' : 'currentColor'; }
}, 250);
setInterval(() => { if (S.role === 'guest') correct(false); }, 500);
setInterval(() => { if (S.role === 'host' && S.src) hostSend(null); }, 3000);

/* ---------- eventos da tela inicial ---------- */
const params = new URLSearchParams(location.search);
const savedName = store.get('sj-name', '');
$('#name-c').value = $('#name-j').value = typeof savedName === 'string' ? savedName : '';
const urlCode = SJ.normCode(params.get('sala'));
if (urlCode) { $('#code-in').value = urlCode; setTimeout(() => ($('#name-j').value ? $('#btn-join') : $('#name-j')).focus(), 50); }
{ const e = store.sget('sj-err'); if (e) { $('#err-j').textContent = SJ.cleanText(e, 200); store.sset('sj-err', null); } }
$('#code-in').addEventListener('input', e => { const c = SJ.normCode(e.target.value); if (c !== e.target.value) e.target.value = c; });

function needPeer(errEl) {
  if (window.Peer) return true;
  errEl.textContent = 'Não foi possível carregar o sistema de salas. Verifique sua internet e recarregue a página.';
  return false;
}
$('#f-create').addEventListener('submit', e => {
  e.preventDefault(); const err = $('#err-c'); err.textContent = '';
  const name = SJ.cleanName($('#name-c').value);
  if (!name) { err.textContent = 'Digite seu nome para criar a sala.'; $('#name-c').focus(); return; }
  if (!needPeer(err)) return;
  store.set('sj-name', name); $('#btn-create').disabled = true; startHost(name);
});
$('#f-join').addEventListener('submit', e => {
  e.preventDefault(); const err = $('#err-j'); err.textContent = '';
  const code = SJ.normCode($('#code-in').value), name = SJ.cleanName($('#name-j').value);
  if (!SJ.validCode(code)) { err.textContent = 'O código tem 6 letras e números. Confira e tente de novo.'; $('#code-in').focus(); return; }
  if (!name) { err.textContent = 'Digite seu nome para entrar.'; $('#name-j').focus(); return; }
  if (!needPeer(err)) return;
  store.set('sj-name', name); $('#btn-join').disabled = true; $('#btn-join').textContent = 'Entrando…';
  startGuest(code, name);
});

/* retoma a sessão depois de recarregar a página */
{
  const sess = store.sget('sj-sess');
  if (sess && SJ.validCode(sess.code) && window.Peer && (!urlCode || urlCode === sess.code)) {
    const name = SJ.cleanName(sess.name) || 'Convidado';
    sess.role === 'host' ? startHost(name, sess.code) : startGuest(sess.code, name);
  }
}

/* ---------- eventos da sala ---------- */
$('#pick').addEventListener('submit', e => {
  e.preventDefault();
  const raw = $('#url').value.trim();
  if (!raw) { $('#err-p').textContent = 'Cole um link primeiro.'; return; }
  const s = SJ.parseLink(raw);
  if (s === 'twitch-live') { $('#err-p').textContent = 'Transmissões ao vivo da Twitch não dá para sincronizar. Use o link de um vídeo gravado (twitch.tv/videos/...).'; return; }
  if (!s) { $('#err-p').textContent = 'Esse link não é válido. Cole o endereço completo, começando com https://'; return; }
  const start = s.start || 0; delete s.start;
  hostLoad(s, start); $('#url').value = '';
});
$('#q').addEventListener('input', () => { const q = $('#q').value.trim(); $('#q-go').href = q ? 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q) : 'https://www.youtube.com'; });
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#q-go').click(); } });
function pickFile(f) {
  if (!f) return;
  if (!/^video\//.test(f.type) && !/\.(mp4|webm|mkv|mov|m4v|ogv)$/i.test(f.name)) { $('#err-p').textContent = 'Esse arquivo não é um vídeo.'; return; }
  if (!vid.captureStream && !vid.mozCaptureStream) { $('#err-p').textContent = 'Este navegador não transmite arquivos. Use Chrome ou Edge no computador.'; return; }
  hostLoad({ kind: 'file', fid: Date.now().toString(36), title: SJ.cleanText(f.name, 140) || 'Arquivo', blob: URL.createObjectURL(f) });
}
$('#file').addEventListener('change', e => { pickFile(e.target.files[0]); e.target.value = ''; });
const drop = $('#drop');
['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => pickFile(e.dataTransfer.files[0]));

$('#play').addEventListener('click', hostToggle);
$('#back').addEventListener('click', () => hostSeek(player.time() - 10));
$('#fwd').addEventListener('click', () => hostSeek(player.time() + 10));
$('#shield').addEventListener('click', () => { if (S.role === 'host') hostToggle(); else if (S.src) flash('Só o anfitrião pode pausar'); });
$('#seek').addEventListener('input', e => {
  S.dragging = true; const d = player.duration();
  paintRange(e.target, e.target.value / 1000); $('#t-cur').textContent = fmt(d * e.target.value / 1000);
});
$('#seek').addEventListener('change', e => { S.dragging = false; const d = player.duration(); if (d) hostSeek(d * e.target.value / 1000); });
$('#vol').addEventListener('input', e => { vol.v = +e.target.value; vol.m = false; paintRange(e.target, vol.v / 100); player.setVolume(vol.v, vol.m); setMuteIcon(); store.set('sj-vol', vol); });
$('#mute').addEventListener('click', () => { vol.m = !vol.m; if (!vol.m && vol.v === 0) { vol.v = 50; $('#vol').value = 50; paintRange($('#vol'), .5); } player.setVolume(vol.v, vol.m); setMuteIcon(); store.set('sj-vol', vol); });
$('#resync').addEventListener('click', () => { S.cool = 0; S.net.send({ t: 'sync' }); correct(true); flash('Sincronizando…'); });
$('#tap').addEventListener('click', () => {
  $('#tap').classList.add('hide'); S.blocked = false;
  if (S.src && S.src.kind === 'file') vid.play().catch(() => {}); else { player.play(); correct(true); }
});
$('#tap').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#tap').click(); } });
$('#fs').addEventListener('click', () => {
  const p = $('#player');
  if (document.fullscreenElement) return document.exitFullscreen();
  if (p.requestFullscreen) p.requestFullscreen().catch(() => toast('Tela cheia não disponível aqui'));
  else if (vid.webkitEnterFullscreen && !vid.classList.contains('hide')) vid.webkitEnterFullscreen();
  else toast('Tela cheia não disponível neste aparelho');
});
document.addEventListener('keydown', e => {
  if (!S.role || /INPUT|TEXTAREA|BUTTON/.test(document.activeElement.tagName) || document.getElementById('modal')) return;
  const k = e.key.toLowerCase();
  if ((k === ' ' || k === 'k') && S.role === 'host') { e.preventDefault(); hostToggle(); }
  else if (k === 'arrowleft' && S.role === 'host') hostSeek(player.time() - 5);
  else if (k === 'arrowright' && S.role === 'host') hostSeek(player.time() + 5);
  else if (k === 'm') $('#mute').click();
  else if (k === 'f') $('#fs').click();
});

async function copy(text, ok) {
  try { await navigator.clipboard.writeText(text); toast(ok); }
  catch (e) { const i = document.createElement('textarea'); i.value = text; document.body.appendChild(i); i.select(); try { document.execCommand('copy'); toast(ok); } catch (x) { toast(text); } i.remove(); }
}
const link = () => location.origin + location.pathname + '?sala=' + S.code;
$('#copy-code').addEventListener('click', () => copy(S.code, 'Código copiado'));
$('#share').addEventListener('click', async () => {
  const text = 'Vem assistir comigo! Código da sala: ' + S.code;
  if (navigator.share && matchMedia('(pointer:coarse)').matches) { try { await navigator.share({ title: 'Sessão Juntos', text, url: link() }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  copy(text + '\n' + link(), 'Convite copiado com o link');
});
$('#theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next; store.set('sj-theme', next); setThemeIcon();
});
function setThemeIcon() { $('#theme use').setAttribute('href', document.documentElement.dataset.theme === 'light' ? '#i-moon' : '#i-sun'); }
setThemeIcon();
$('#leave').addEventListener('click', async () => {
  if (S.role === 'host' && S.people.length > 1 && !(await ask('Encerrar a sala?', 'Todos os participantes serão desconectados.', 'Encerrar'))) return;
  S.code = ''; backHome();
});
window.addEventListener('beforeunload', e => { if (S.role === 'host' && S.people.length > 1) { e.preventDefault(); e.returnValue = ''; } });

document.querySelectorAll('.tab').forEach(tab => tab.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', String(t === tab)));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.id === tab.dataset.pane));
  $('#chat').classList.toggle('hide', tab.dataset.pane !== 'p-chat');
  if (tab.dataset.pane === 'p-chat') { S.unread = 0; tab.textContent = 'Chat'; }
}));
const sendLimit = SJ.limiter(5, 8000);
$('#chat').addEventListener('submit', e => {
  e.preventDefault();
  const text = SJ.cleanText($('#msg').value, 300); if (!text) return;
  if (!sendLimit()) { toast('Calma! Espere um pouco antes de mandar outra mensagem.'); return; }
  $('#msg').value = '';
  if (S.role === 'host') chatOut({ id: 'host', name: S.me.name, color: S.me.color, text });
  else S.net.send({ t: 'chat', text });
});
})();
