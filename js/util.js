'use strict';
/* Utilitários compartilhados: DOM, armazenamento seguro, validação e limites. */
const SJ = window.SJ = {};

SJ.$ = s => document.querySelector(s);
SJ.PREFIX = 'sessaojuntos-v2-';
SJ.CODE_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
SJ.MAX_GUESTS = 15;
SJ.COLORS = ['#e0434f', '#3b82f6', '#22a06b', '#d97706', '#8b5cf6', '#db2777', '#0891b2', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#c026d3', '#ca8a04', '#2563eb', '#16a34a', '#9333ea'];

SJ.newCode = () => {
  const a = new Uint32Array(6); crypto.getRandomValues(a);
  return Array.from(a, n => SJ.CODE_ABC[n % SJ.CODE_ABC.length]).join('');
};
SJ.validCode = c => typeof c === 'string' && c.length === 6 && [...c].every(ch => SJ.CODE_ABC.includes(ch));
SJ.normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);

SJ.cleanText = (v, max) => typeof v !== 'string' ? '' : v.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
SJ.cleanName = v => SJ.cleanText(v, 24);
SJ.num = (v, min, max) => typeof v === 'number' && isFinite(v) ? Math.min(max, Math.max(min, v)) : null;

SJ.fmt = t => {
  t = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
};

SJ.store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  sget(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch (e) { return null; } },
  sset(k, v) { try { v === null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};

/* Limite por janela de tempo: devolve false quando estoura. */
SJ.limiter = (max, ms) => {
  let hits = [];
  return () => { const now = Date.now(); hits = hits.filter(t => now - t < ms); if (hits.length >= max) return false; hits.push(now); return true; };
};

/* Fontes de vídeo: só estes formatos circulam pela rede. */
SJ.srcKey = s => !s ? '' : s.kind === 'yt' ? 'yt:' + s.id : s.kind === 'url' ? 'url:' + s.url : 'file:' + s.fid;
SJ.validSrc = s => {
  if (s === null) return null;
  if (!s || typeof s !== 'object') return undefined;
  const title = SJ.cleanText(s.title, 140) || 'Vídeo';
  if (s.kind === 'yt' && typeof s.id === 'string' && /^[\w-]{11}$/.test(s.id)) return { kind: 'yt', id: s.id, title };
  if (s.kind === 'url' && typeof s.url === 'string' && s.url.length <= 2000 && /^https?:\/\//i.test(s.url)) return { kind: 'url', url: s.url, title };
  if (s.kind === 'file' && typeof s.fid === 'string' && /^[\w-]{1,24}$/.test(s.fid)) return { kind: 'file', fid: s.fid, title };
  return undefined;
};

SJ.parseLink = raw => {
  let u;
  try { u = new URL(String(raw).trim()); } catch (e) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let id = '';
  if (host === 'youtu.be') id = u.pathname.split('/')[1] || '';
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') id = u.searchParams.get('v') || (u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/) || [])[1] || '';
  if (host === 'youtu.be' || host.endsWith('youtube.com')) {
    if (!/^[\w-]{11}$/.test(id)) return null;
    const t = parseInt(u.searchParams.get('t') || u.searchParams.get('start') || '0', 10) || 0;
    return { kind: 'yt', id, title: 'Vídeo do YouTube', start: t };
  }
  if (host.endsWith('dropbox.com')) { u.searchParams.delete('dl'); u.searchParams.set('raw', '1'); }
  let name = u.hostname;
  try { name = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || u.hostname); } catch (e) {}
  return { kind: 'url', url: u.href, title: SJ.cleanText(name, 140) };
};

SJ.loadScript = (() => {
  const cache = {};
  return src => cache[src] || (cache[src] = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.async = true;
    s.onload = res; s.onerror = () => { delete cache[src]; rej(new Error('load')); };
    document.head.appendChild(s);
  }));
})();
