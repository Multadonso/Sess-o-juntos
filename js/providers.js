'use strict';
/* Players de outros sites (Vimeo, Twitch, Dailymotion), todos com a mesma interface:
   load(src, start, autoplay), play(), pause(), seek(t), time(), duration(), isPlaying(), setVolume(v, muted), destroy(), ready.
   Eventos: play, pause, seeked, ended, buffering, ready, blocked, error, title. */
SJ.EXT = {};

/* Base: guarda o tempo localmente e projeta entre as atualizações do player. */
class ExtBase {
  constructor(box, emit) { this.box = box; this.emit = emit; this.ready = false; this.t = 0; this.tAt = 0; this.d = 0; this.playing = false; this.blockT = 0; }
  _time(t, d) { if (typeof t === 'number' && isFinite(t)) { this.t = t; this.tAt = performance.now(); } if (typeof d === 'number' && isFinite(d) && d > 0) this.d = d; }
  time() { return this.t + (this.playing && this.tAt ? (performance.now() - this.tAt) / 1000 : 0); }
  duration() { return this.d; }
  isPlaying() { return this.playing; }
  _state(ev) {
    if (ev === 'play') { this.playing = true; clearTimeout(this.blockT); }
    if (ev === 'pause' || ev === 'ended') { this.tAt && this._time(this.time()); this.playing = false; }
    this.emit(ev);
  }
  _watchBlock() { clearTimeout(this.blockT); this.blockT = setTimeout(() => { if (!this.playing) this.emit('blocked'); }, 3000); }
  _mount() { const d = document.createElement('div'); d.id = 'ext-' + Math.random().toString(36).slice(2, 8); this.box.replaceChildren(d); return d; }
  destroy() { clearTimeout(this.blockT); clearInterval(this.poll); }
}

SJ.EXT.vimeo = class extends ExtBase {
  async load(src, start, autoplay) {
    await SJ.loadScript('https://player.vimeo.com/api/player.js');
    const url = 'https://vimeo.com/' + src.id + (src.h ? '/' + src.h : '');
    this.ready = false; this.t = start; this.tAt = 0; this.d = 0;
    if (!this.p) {
      this.p = new Vimeo.Player(this._mount(), { url, controls: false, autoplay: false, playsinline: true, dnt: true, title: false, byline: false, portrait: false, keyboard: false });
      const p = this.p;
      p.on('play', () => this._state('play'));
      p.on('pause', () => this._state('pause'));
      p.on('ended', () => this._state('ended'));
      p.on('seeked', d => { this._time(d && d.seconds); this.emit('seeked'); });
      p.on('timeupdate', d => this._time(d && d.seconds, d && d.duration));
      p.on('bufferstart', () => this.emit('buffering'));
      p.on('bufferend', () => this.emit('ready'));
      p.on('error', () => this.emit('error'));
    } else await this.p.loadVideo({ url });
    await this.p.ready();
    this.d = await this.p.getDuration().catch(() => 0);
    if (start) await this.p.setCurrentTime(start).catch(() => {});
    this.ready = true; this.emit('ready');
    this.p.getVideoTitle().then(t => t && this.emit('title', t)).catch(() => {});
    if (autoplay) this.play();
  }
  play() { if (!this.p) return; this._watchBlock(); this.p.play().catch(e => { if (e && e.name === 'NotAllowedError') this.emit('blocked'); }); }
  pause() { if (this.p) this.p.pause().catch(() => {}); }
  seek(t) { if (!this.p) return; this._time(t); this.p.setCurrentTime(t).catch(() => {}); }
  setVolume(v, m) { if (this.p) this.p.setVolume(m ? 0 : v / 100).catch(() => {}); }
  destroy() { super.destroy(); if (this.p) this.p.destroy().catch(() => {}); this.p = null; }
};

SJ.EXT.twitch = class extends ExtBase {
  async load(src, start, autoplay) {
    await SJ.loadScript('https://player.twitch.tv/js/embed/v1.js');
    this.ready = false; this.t = start; this.tAt = 0;
    if (!this.p) {
      const el = this._mount();
      this.p = new Twitch.Player(el.id, { video: src.id, width: '100%', height: '100%', parent: [location.hostname], autoplay: !!autoplay, muted: false, time: Math.floor(start) + 's' });
      const P = Twitch.Player, p = this.p;
      p.addEventListener(P.READY, () => { this.ready = true; this.emit('ready'); });
      p.addEventListener(P.PLAY, () => this._state('play'));
      p.addEventListener(P.PLAYING, () => this._state('play'));
      p.addEventListener(P.PAUSE, () => this._state('pause'));
      p.addEventListener(P.ENDED, () => this._state('ended'));
      p.addEventListener(P.SEEK, d => { this._time(d && d.position); this.emit('seeked'); });
      this.poll = setInterval(() => { try { this._time(p.getCurrentTime(), p.getDuration()); } catch (e) {} }, 500);
    } else { this.p.setVideo(src.id, start); this.ready = true; if (autoplay) this.play(); else this.pause(); }
    if (autoplay) this._watchBlock();
  }
  play() { if (this.p) { this._watchBlock(); this.p.play(); } }
  pause() { if (this.p) this.p.pause(); }
  seek(t) { if (this.p) { this._time(t); this.p.seek(t); } }
  setVolume(v, m) { if (!this.p) return; try { this.p.setVolume(v / 100); this.p.setMuted(!!m); } catch (e) {} }
  destroy() { super.destroy(); this.p = null; }
};

SJ.EXT.dm = class extends ExtBase {
  async load(src, start, autoplay) {
    await SJ.loadScript('https://geo.dailymotion.com/libs/player/x8lr5.js');
    this.ready = false; this.t = start; this.tAt = 0;
    if (!this.p) {
      this.p = await dailymotion.createPlayer(this._mount().id, { video: src.id, params: { startTime: Math.floor(start), mute: false } });
      const E = dailymotion.events || {}, p = this.p;
      const on = (name, fn) => { if (E[name]) p.on(E[name], fn); };
      on('VIDEO_PLAY', () => this._state('play'));
      on('VIDEO_PLAYING', () => this._state('play'));
      on('VIDEO_PAUSE', () => this._state('pause'));
      on('VIDEO_END', () => this._state('ended'));
      on('VIDEO_SEEKEND', s => { this._time(s && s.videoTime); this.emit('seeked'); });
      on('VIDEO_BUFFERING', () => this.emit('buffering'));
      on('VIDEO_TIMECHANGE', s => this._time(s && s.videoTime, s && s.videoDuration));
      on('PLAYER_ERROR', () => this.emit('error'));
      this.poll = setInterval(() => { p.getState().then(s => { this._time(s.videoTime, s.videoDuration); if (s.videoTitle && s.videoTitle !== this.title) { this.title = s.videoTitle; this.emit('title', s.videoTitle); } }).catch(() => {}); }, 1000);
    } else { await this.p.loadContent({ video: src.id }); if (start) this.p.seek(start); }
    this.ready = true; this.emit('ready');
    if (autoplay) this.play(); else this.pause();
  }
  play() { if (this.p) { this._watchBlock(); this.p.play(); } }
  pause() { if (this.p) this.p.pause(); }
  seek(t) { if (this.p) { this._time(t); this.p.seek(t); } }
  setVolume(v, m) { if (!this.p) return; try { this.p.setVolume(m ? 0 : v / 100); if (this.p.setMute) this.p.setMute(!!m); } catch (e) {} }
  destroy() { super.destroy(); try { if (this.p && this.p.destroy) this.p.destroy(); } catch (e) {} this.p = null; }
};
