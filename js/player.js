'use strict';
/* Player único para YouTube, vídeo por link (mp4/webm/m3u8), arquivo local e transmissão ao vivo.
   Eventos emitidos: play, pause, seeked, ended, buffering, ready, blocked, error, title. */
SJ.Player = class {
  constructor(video, ytId, emit) {
    this.v = video; this.ytId = ytId; this.emit = emit;
    this.kind = null; this.yt = null; this.ytReady = false; this.ytPending = null; this.ytBlockTimer = 0;
    this.hls = null; this.blob = ''; this.vol = 80; this.muted = false; this.ended = false; this.buffering = false;
    const fwd = { play: 'play', pause: 'pause', seeked: 'seeked', ended: 'ended', waiting: 'buffering', playing: 'ready', canplay: 'ready', error: 'error' };
    for (const [ev, out] of Object.entries(fwd)) video.addEventListener(ev, () => {
      if (this.kind === 'yt' || !this.kind) return;
      if (ev === 'error' && !video.getAttribute('src') && !video.srcObject) return;
      this.buffering = ev === 'waiting';
      if (ev === 'ended') this.ended = true; else if (ev === 'play') this.ended = false;
      this.emit(out);
    });
  }

  static ytApi() {
    return SJ.Player._yt || (SJ.Player._yt = new Promise((res, rej) => {
      if (window.YT && YT.Player) return res();
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (prev) prev(); res(); };
      SJ.loadScript('https://www.youtube.com/iframe_api').catch(e => { SJ.Player._yt = null; rej(e); });
    }));
  }

  _resetHtml(keepStream) {
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    const v = this.v; v.pause(); v.playbackRate = 1;
    if (!keepStream) v.srcObject = null;
    if (v.getAttribute('src')) { v.removeAttribute('src'); v.load(); }
    if (this.blob) { URL.revokeObjectURL(this.blob); this.blob = ''; }
  }

  /* src: {kind, id|url|blob}, opts: {start, autoplay} */
  async load(src, opts = {}) {
    const start = Math.max(0, opts.start || 0), autoplay = !!opts.autoplay;
    this.ended = false; this.buffering = true;
    const box = this.v.parentElement.querySelector('.yt');
    if (!src) { this.kind = null; this._resetHtml(); if (this.ytReady) this.yt.stopVideo(); box.style.visibility = 'hidden'; this.v.classList.add('hide'); return; }
    this.kind = src.kind === 'file' ? (src.blob ? 'local' : 'stream') : src.kind;

    if (this.kind === 'yt') {
      this._resetHtml(); this.v.classList.add('hide'); box.style.visibility = 'visible';
      this.ytPending = { id: src.id, start, autoplay };
      try { await SJ.Player.ytApi(); } catch (e) { this.emit('error'); return; }
      if (this.kind !== 'yt') return;
      if (!this.yt) this._makeYt();
      else if (this.ytReady) this._ytLoad();
      return;
    }

    if (this.ytReady) this.yt.stopVideo();
    box.style.visibility = 'hidden'; this.v.classList.remove('hide');
    if (this.kind === 'stream') { this._resetHtml(true); return; }
    this._resetHtml();
    const v = this.v;
    if (this.kind === 'local') { this.blob = src.blob; v.src = src.blob; }
    else if (/\.m3u8($|\?)/i.test(src.url) && !v.canPlayType('application/vnd.apple.mpegurl')) {
      try { await SJ.loadScript('https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js'); } catch (e) { this.emit('error'); return; }
      if (!window.Hls || !Hls.isSupported()) { this.emit('error'); return; }
      this.hls = new Hls({ maxBufferLength: 30, backBufferLength: 30 });
      this.hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) this.emit('error'); });
      this.hls.loadSource(src.url); this.hls.attachMedia(v);
    } else v.src = src.url;
    this._applyVol();
    if (start) v.addEventListener('loadedmetadata', () => { v.currentTime = start; }, { once: true });
    if (autoplay) this.play();
  }

  setStream(stream) {
    if (this.kind !== 'stream') return;
    this.v.srcObject = stream; this._applyVol();
    this.v.play().catch(() => this.emit('blocked'));
  }

  _makeYt() {
    const p = this.ytPending;
    this.yt = new YT.Player(this.ytId, {
      videoId: p.id,
      playerVars: { controls: 0, disablekb: 1, rel: 0, playsinline: 1, fs: 0, iv_load_policy: 3, modestbranding: 1, start: Math.floor(p.start), autoplay: p.autoplay ? 1 : 0, origin: location.origin },
      events: {
        onReady: () => { this.ytReady = true; this._applyVol(); this._ytLoad(true); this.emit('ready'); },
        onStateChange: e => {
          if (this.kind !== 'yt') return;
          const s = e.data;
          this.buffering = s === 3;
          if (s === 1) { clearTimeout(this.ytBlockTimer); this.ended = false; this.emit('play'); this._title(); }
          else if (s === 2) this.emit('pause');
          else if (s === 0) { this.ended = true; this.emit('ended'); }
          else if (s === 3) this.emit('buffering');
          else if (s === 5) this.emit('ready');
        },
        onError: () => this.emit('error')
      }
    });
  }

  _ytLoad(first) {
    const p = this.ytPending; if (!p) return; this.ytPending = null;
    if (first) { if (p.autoplay) this.play(); return; }
    if (p.autoplay) this.yt.loadVideoById({ videoId: p.id, startSeconds: p.start });
    else this.yt.cueVideoById({ videoId: p.id, startSeconds: p.start });
    if (p.autoplay) this._watchBlock();
  }

  _title() { try { const t = this.yt.getVideoData().title; if (t) this.emit('title', t); } catch (e) {} }
  _watchBlock() {
    clearTimeout(this.ytBlockTimer);
    this.ytBlockTimer = setTimeout(() => { if (this.kind === 'yt' && this.ytReady && ![1, 3].includes(this.yt.getPlayerState())) this.emit('blocked'); }, 2500);
  }

  play() {
    if (this.kind === 'yt') { if (this.ytReady) { this.yt.playVideo(); this._watchBlock(); } else if (this.ytPending) this.ytPending.autoplay = true; return; }
    if (!this.kind) return;
    const p = this.v.play();
    if (p) p.catch(e => { if (e && e.name === 'NotAllowedError') this.emit('blocked'); });
  }
  pause() {
    if (this.kind === 'yt') { if (this.ytReady) this.yt.pauseVideo(); else if (this.ytPending) this.ytPending.autoplay = false; return; }
    if (this.kind) this.v.pause();
  }
  seek(t) {
    t = Math.max(0, t);
    if (this.kind === 'yt') { if (this.ytReady) this.yt.seekTo(t, true); else if (this.ytPending) this.ytPending.start = t; }
    else if (this.kind === 'url' || this.kind === 'local') { const d = this.duration(); this.v.currentTime = d ? Math.min(t, d - 0.1) : t; }
  }
  rate(r) { if ((this.kind === 'url' || this.kind === 'local') && Math.abs(this.v.playbackRate - r) > 0.001) this.v.playbackRate = r; }
  time() { if (this.kind === 'yt') return this.ytReady ? this.yt.getCurrentTime() || 0 : 0; return this.v.currentTime || 0; }
  duration() { if (this.kind === 'yt') return this.ytReady ? this.yt.getDuration() || 0 : 0; const d = this.v.duration; return isFinite(d) ? d : 0; }
  isPlaying() { if (this.kind === 'yt') return this.ytReady && this.yt.getPlayerState() === 1; return !!this.kind && !this.v.paused && !this.v.ended; }
  ready() { return this.kind === 'yt' ? this.ytReady && !this.ytPending : this.v.readyState >= 1; }
  setVolume(vol, muted) { this.vol = vol; this.muted = muted; this._applyVol(); }
  _applyVol() {
    this.v.volume = this.vol / 100; this.v.muted = this.muted || this.vol === 0;
    if (this.ytReady) { this.yt.setVolume(this.vol); (this.muted || this.vol === 0) ? this.yt.mute() : this.yt.unMute(); }
  }
  captureStream() {
    const f = this.v.captureStream || this.v.mozCaptureStream;
    return f ? f.call(this.v) : null;
  }
};
