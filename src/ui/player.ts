// The player screen. The film is the hero: chrome appears when you reach for it and leaves when you
// watch. Every action answers at once (a flash, a value, a moved bar); every wait says what's happening;
// anything that jumps you somewhere offers the way back.

import {
  ArrowLeft, Captions, Check, CircleAlert, Clapperboard, FileX, Gauge, Keyboard, Maximize, Minimize,
  Minus, Moon, Pause, PictureInPicture2, Play, Plus, RotateCcw, RotateCw, Settings2, TriangleAlert, Volume2, VolumeX,
  type IconNode,
} from 'lucide';
import { readCues, type CueRef } from '../media/mkv.ts';
import { audioName, channelsLabel, probe, resolutionLabel, videoName, type MediaInfo } from '../media/probe.ts';
import { BlobReader } from '../media/reader.ts';
import { checkPlayable } from '../media/support.ts';
import { captureFrame } from '../lib/frames.ts';
import { movies, type MovieRecord, type Settings } from '../lib/store.ts';
import { SubtitleRenderer, type SubtitleBackground, type SubtitleSize } from '../subs/render.ts';
import { describeSidecar, disambiguate, embeddedSources, loadSubtitles, type LoadedSubtitles, type SubtitleSource } from '../subs/tracks.ts';
import { clock, h, hideTooltip, icon, timeOfDay, tooltip } from './dom.ts';
import { Popover } from './popover.ts';
import { Seekbar } from './seekbar.ts';
import { openShortcuts } from './shortcuts.ts';
import { Sound } from './sound.ts';
import { VolumeControl } from './volume.ts';

export interface PlayerHost {
  settings: Settings;
  saveSettings(): void;
  close(): void;
  pickSubtitleFiles(): Promise<{ file: File; handle?: FileSystemFileHandle }[]>;
}

export interface Sidecar {
  name: string;
  getFile: () => Promise<File>;
}

export interface PlayRequest {
  record: MovieRecord;
  file: File;
  sidecars: Sidecar[];
}

const HIDE_AFTER = 2600;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const JUMP_BACK_THRESHOLD = 60;

interface Message {
  tone: 'danger' | 'calm';
  icon: IconNode;
  title: string;
  body: string;
  detail?: string;
  actions: { label: string; variant: 'primary' | 'secondary'; run: () => void }[];
}

export class Player {
  readonly el: HTMLDivElement;
  private host: PlayerHost;
  private record: MovieRecord;
  private file: File;
  private sidecars: Sidecar[];
  private video: HTMLVideoElement;
  private url: string;
  private sound: Sound;
  private renderer: SubtitleRenderer;
  private seekbar: Seekbar;
  private volume: VolumeControl;
  private subsPop: Popover;
  private settingsPop: Popover;
  private top: HTMLElement;
  private bottom: HTMLElement;
  private playBtn: HTMLButtonElement;
  private timeBtn: HTMLButtonElement;
  private endsEl: HTMLSpanElement;
  private subsBtn: HTMLButtonElement;
  private settingsBtn: HTMLButtonElement;
  private pipBtn: HTMLButtonElement;
  private fullBtn: HTMLButtonElement;
  private osdEl: HTMLDivElement;
  private flashEl: HTMLDivElement;
  private messageEl: HTMLDivElement | null = null;
  private toastEl: HTMLDivElement | null = null;

  private info: MediaInfo | null = null;
  private videoCues: CueRef[] = [];
  /** The MKV index is read beside playback, not before it; embedded subtitles wait for it. */
  private cuesReady: Promise<unknown> = Promise.resolve();
  private artworkUrl = '';
  private sources: SubtitleSource[] = [];
  private active: { source: SubtitleSource; data: LoadedSubtitles } | null = null;
  private lastSource: SubtitleSource | null = null;
  private selectToken = 0;
  private delay = 0;

  private hideTimer = 0;
  private osdTimer = 0;
  private toastTimer = 0;
  private endsTimer = 0;
  private raf = 0;
  private lastSave = 0;
  private stageSize = '';
  private held = false;
  private destroyed = false;
  private silent = false;
  private started = false;
  /** Where a seek-bar drag began, so a long drag can offer the way back. */
  private dragOrigin: number | null = null;
  private pip: { win: Window; placeholder: HTMLElement } | null = null;

  constructor(host: PlayerHost, req: PlayRequest) {
    this.host = host;
    this.record = req.record;
    this.file = req.file;
    this.sidecars = req.sidecars;
    this.url = URL.createObjectURL(req.file);

    this.video = h('video', { class: 'player-video', playsinline: true, preload: 'auto' });
    this.sound = new Sound(this.video);
    const subsLayer = h('div', { class: 'player-subs' });
    this.renderer = new SubtitleRenderer(subsLayer, this.video);
    this.seekbar = new Seekbar({ onSeek: (t, commit) => this.seekTo(t, commit ? 'bar' : 'preview') });
    this.volume = new VolumeControl({
      onChange: (v) => this.setVolume(v),
      onToggleMute: () => this.toggleMute(),
    });

    // ---- top bar ----
    const back = h('button', { class: 'player-back', type: 'button' }, icon(ArrowLeft), 'Movies');
    tooltip(back, 'Back to your movies');
    back.addEventListener('click', () => this.host.close());
    this.top = h(
      'header',
      { class: 'player-top' },
      back,
      h('div', { class: 'player-title' }, h('strong', { class: 'u-truncate' }, this.record.title), this.record.year ? h('span', {}, this.record.year) : null),
    );

    // ---- bottom bar ----
    this.playBtn = this.filmButton(Play, 'Play', 'K', () => this.togglePlay());
    this.playBtn.dataset.icon = 'fill';
    const back10 = this.filmButton(RotateCcw, 'Back 10 seconds', 'J', () => this.seekBy(-10));
    const fwd10 = this.filmButton(RotateCw, 'Forward 10 seconds', 'L', () => this.seekBy(10));
    for (const b of [back10, fwd10]) b.append(h('span', { class: 'skip-num', 'aria-hidden': 'true' }, '10'));
    this.timeBtn = h('button', { class: 'film-text-btn time-now', type: 'button' }, '0:00');
    tooltip(this.timeBtn, () => (this.host.settings.timeDisplay === 'elapsed' ? 'Show time left' : 'Show time played'));
    this.timeBtn.addEventListener('click', () => {
      this.host.settings.timeDisplay = this.host.settings.timeDisplay === 'elapsed' ? 'remaining' : 'elapsed';
      this.host.saveSettings();
      this.drawTime();
    });
    this.endsEl = h('span', { class: 'time-ends' });
    tooltip(this.endsEl, 'When the film ends, at this speed');

    this.subsBtn = this.filmButton(Captions, 'Subtitles', 'C', () => {});
    this.settingsBtn = this.filmButton(Settings2, 'Settings', '', () => {});
    this.pipBtn = this.filmButton(PictureInPicture2, 'Picture in picture', 'P', () => void this.togglePip());
    this.fullBtn = this.filmButton(Maximize, 'Full screen', 'F', () => void this.toggleFullscreen());

    this.bottom = h(
      'div',
      { class: 'player-bottom' },
      this.seekbar.el,
      h(
        'div',
        { class: 'bar' },
        h('div', { class: 'bar-group' }, this.playBtn, back10, fwd10, this.volume.el, h('div', { class: 'time' }, this.timeBtn, this.endsEl)),
        h('div', { class: 'bar-group' }, this.subsBtn, this.settingsBtn, this.pipBtn, this.fullBtn),
      ),
    );

    this.osdEl = h('div', { class: 'osd', role: 'status', 'aria-live': 'polite' });
    this.flashEl = h('div', { class: 'flash', 'aria-hidden': 'true' });
    const hit = h('div', { class: 'player-hit' });
    const loading = h('div', { class: 'loading', 'aria-hidden': 'true' }, h('div', { class: 'spinner' }));

    this.el = h(
      'div',
      { class: 'player', 'data-controls': 'visible', role: 'region', 'aria-label': `Player: ${this.record.title}` },
      this.video,
      subsLayer,
      hit,
      this.flashEl,
      loading,
      this.top,
      this.bottom,
      this.osdEl,
    );

    this.subsPop = new Popover(this.el, this.subsBtn, 'Subtitles', () => this.renderSubsMenu(), (open) => this.onMenu(open, this.subsPop));
    this.settingsPop = new Popover(this.el, this.settingsBtn, 'Settings', () => this.renderSettingsMenu(), (open) => this.onMenu(open, this.settingsPop));

    // ---- input ----
    let lastClick = 0;
    hit.addEventListener('click', () => {
      lastClick = performance.now();
      this.togglePlay();
    });
    hit.addEventListener('dblclick', () => {
      // Both clicks toggled play; toggle once more so a double-click only changes full screen.
      if (performance.now() - lastClick < 600) this.togglePlay(false);
      void this.toggleFullscreen();
    });
    this.el.addEventListener('pointermove', (e) => {
      if (e.movementX || e.movementY) this.poke();
    });
    this.el.addEventListener('pointerdown', () => this.poke());
    for (const bar of [this.top, this.bottom]) {
      bar.addEventListener('pointerenter', () => {
        this.held = true;
        this.poke();
      });
      bar.addEventListener('pointerleave', () => {
        this.held = false;
        this.poke();
      });
    }
    this.el.addEventListener('focusin', () => this.poke());
    this.attachKeys(document);
    document.addEventListener('fullscreenchange', this.onFullscreen);
    window.addEventListener('pagehide', this.onPageHide);
    document.addEventListener('visibilitychange', this.onVisibility);

    this.bindVideo();
    this.applySettings();
    this.video.src = this.url;
    this.drawPlay();
    this.setupMediaSession();
    this.endsTimer = window.setInterval(() => this.drawTime(), 15000);
    this.loop();
    void this.prepare();
  }

  get key(): string {
    return this.record.key;
  }

  // ---------------------------------------------------------------- setup

  private filmButton(node: IconNode, label: string, key: string, run: () => void): HTMLButtonElement {
    const b = h('button', { class: 'film-btn', type: 'button', 'aria-label': label }, icon(node));
    tooltip(b, () => b.getAttribute('aria-label') ?? label, key || undefined);
    b.addEventListener('click', run);
    return b;
  }

  private applySettings() {
    const s = this.host.settings;
    this.sound.setVolume(s.volume);
    this.sound.setMuted(s.muted);
    this.sound.setNightMode(s.nightMode);
    this.volume.set(s.volume, s.muted);
    this.renderer.setStyle({ size: s.subtitleSize, background: s.subtitleBackground });
  }

  private bindVideo() {
    const v = this.video;
    v.addEventListener('play', () => {
      this.drawPlay();
      this.poke();
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing';
    });
    v.addEventListener('pause', () => {
      this.drawPlay();
      this.poke();
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused';
      if (!v.ended) void this.saveProgress(true);
    });
    v.addEventListener('timeupdate', () => {
      this.seekbar.setTime(v.currentTime);
      this.drawTime();
      if (performance.now() - this.lastSave > 10000 && !v.paused) void this.saveProgress(false);
    });
    v.addEventListener('progress', () => this.seekbar.setBuffered(v.buffered));
    v.addEventListener('durationchange', () => {
      this.seekbar.setDuration(v.duration);
      this.drawTime();
    });
    v.addEventListener('waiting', () => (this.el.dataset.waiting = 'true'));
    v.addEventListener('seeking', () => (this.el.dataset.waiting = 'true'));
    for (const e of ['playing', 'canplay', 'seeked', 'pause']) v.addEventListener(e, () => (this.el.dataset.waiting = 'false'));
    v.addEventListener('ratechange', () => {
      this.drawTime();
      this.settingsPop.refresh();
      this.drawBadges();
    });
    v.addEventListener('ended', () => void this.onEnded());
    v.addEventListener('error', () => this.onMediaError());
  }

  /** Reads the file's insides: plays what Chrome can, explains what it can't, finds built-in subtitles. */
  private async prepare() {
    const r = new BlobReader(this.file);
    const info = await probe(r).catch(() => null);
    if (this.destroyed) return;
    this.info = info;
    if (info) {
      const verdict = checkPlayable(info);
      if (verdict.problem) {
        const problem = verdict.problem;
        this.showMessage({
          tone: 'danger',
          icon: problem.canPlaySilently ? VolumeX : TriangleAlert,
          title: problem.title,
          body: problem.body,
          detail: this.file.name,
          actions: [
            ...(problem.canPlaySilently
              ? [{ label: 'Play without sound', variant: 'primary' as const, run: () => this.startSilently() }]
              : []),
            { label: 'Back to movies', variant: 'secondary', run: () => this.host.close() },
          ],
        });
        if (!problem.canPlaySilently) return;
      }
      this.seekbar.setChapters(info.chapters);
      const v = info.mkv?.tracks.find((t) => t.kind === 'video');
      if (info.mkv && v) {
        const mkv = info.mkv;
        this.cuesReady = readCues(r, mkv, [v.number]).then((cues) => (this.videoCues = cues.get(v.number) ?? []), () => {});
      }
      this.sources = disambiguate(embeddedSources(info.subtitles));
    }
    this.drawBadges();
    // Playback starts now; subtitle files are read and named alongside it.
    const playing = this.messageEl ? Promise.resolve() : this.start();
    await this.findSidecars();
    await playing;
    if (this.destroyed) return;
    this.chooseInitialSubtitle();
    void this.rememberDetails();
  }

  private async findSidecars() {
    const movieBase = this.file.name.replace(/\.[^.]+$/, '');
    const described = await Promise.all(
      this.sidecars.map(async (s) => {
        try {
          return await describeSidecar(await s.getFile(), movieBase, s.getFile);
        } catch {
          return null;
        }
      }),
    );
    // The same file often ships twice (beside the film and in Subs/); show it once.
    const seen = new Set<string>();
    const files: SubtitleSource[] = [];
    for (const d of described) {
      if (!d || seen.has(d.hash)) continue;
      seen.add(d.hash);
      const { hash: _hash, ...source } = d;
      files.push(source);
    }
    files.sort((a, b) => a.label.localeCompare(b.label));
    this.sources = disambiguate([...this.sources, ...files]);
    this.subsPop.refresh();
  }

  private chooseInitialSubtitle() {
    const saved = this.record.subtitle;
    if (saved) {
      this.delay = saved.delay ?? 0;
      this.renderer.setDelay(this.delay);
      const source = this.sources.find((s) => s.id === saved.id);
      if (source) void this.selectSubtitle(source, { announce: 'Subtitles' });
      return;
    }
    const lang = this.host.settings.subtitleLanguage;
    if (!lang) return;
    const candidates = this.sources.filter((s) => s.language.split('-')[0] === lang.split('-')[0]);
    const plain = candidates.find((s) => !/SDH|Forced/.test(s.label)) ?? candidates[0];
    if (plain) void this.selectSubtitle(plain, { announce: 'Subtitles', remember: false });
  }

  private async start() {
    if (this.started) return;
    this.started = true;
    const v = this.video;
    if (v.readyState < 1) {
      // An error before metadata is explained by onMediaError; it must not leave this waiting forever.
      await new Promise((r) => {
        v.addEventListener('loadedmetadata', r, { once: true });
        v.addEventListener('error', r, { once: true });
      });
    }
    if (this.destroyed || v.error) return;
    const d = v.duration;
    const pos = this.record.position ?? 0;
    if (!this.record.finished && pos > 30 && Number.isFinite(d) && pos < d - 60) {
      v.currentTime = pos;
      this.seekbar.setTime(pos);
      this.drawTime();
      this.showToast(`Resumed at ${clock(pos)}`, { label: 'Start over', run: () => this.seekTo(0, 'restart') });
    }
    try {
      await v.play();
    } catch {
      this.drawPlay(); // Chrome wants a click first; the play button is right there.
    }
  }

  private startSilently() {
    this.silent = true;
    this.clearMessage();
    this.sound.setMuted(true);
    this.volume.set(this.host.settings.volume, true);
    void this.start();
  }

  /** Stores what the library shows about this film, read from the file rather than its name. */
  private async rememberDetails() {
    const info = this.info;
    const d = Number.isFinite(this.video.duration) && this.video.duration > 0 ? this.video.duration : info?.duration;
    const details = {
      resolution: resolutionLabel(info?.video),
      channels: channelsLabel(info?.audio[0]?.channels),
      subtitles: this.sources.length,
    };
    const next = await movies.update(this.record.key, { details, duration: d || this.record.duration });
    if (next) this.record = { ...this.record, details: next.details, duration: next.duration };
  }

  private setupMediaSession() {
    const ms = navigator.mediaSession;
    if (!ms) return;
    if (this.record.poster) this.artworkUrl = URL.createObjectURL(this.record.poster);
    const artwork = this.artworkUrl ? [{ src: this.artworkUrl, sizes: '640x360', type: 'image/jpeg' }] : [];
    ms.metadata = new MediaMetadata({ title: this.record.title, artist: this.record.year ?? '', artwork });
    const set = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        /* unsupported action */
      }
    };
    set('play', () => void this.video.play());
    set('pause', () => this.video.pause());
    set('seekbackward', (d) => this.seekBy(-(d.seekOffset ?? 10)));
    set('seekforward', (d) => this.seekBy(d.seekOffset ?? 10));
    set('seekto', (d) => d.seekTime !== undefined && this.seekTo(d.seekTime, 'bar'));
  }

  // ---------------------------------------------------------------- render loop

  private loop = () => {
    if (this.destroyed) return;
    const size = `${this.el.clientWidth}x${this.el.clientHeight}`;
    if (size !== this.stageSize) {
      this.stageSize = size;
      this.renderer.invalidate();
    }
    this.renderer.update();
    const win = this.el.ownerDocument.defaultView ?? window;
    this.raf = win.requestAnimationFrame(this.loop);
  };

  // ---------------------------------------------------------------- controls visibility

  /** Shows the controls, then hides them after a still moment while the film plays. */
  private poke() {
    this.el.dataset.controls = 'visible';
    this.renderer.setLift(this.bottom.offsetHeight - 40);
    clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.maybeHide(), HIDE_AFTER);
  }

  private maybeHide(waited = false) {
    const v = this.video;
    if (v.paused || this.held || this.subsPop.isOpen || this.settingsPop.isOpen || this.messageEl) {
      this.hideTimer = window.setTimeout(() => this.maybeHide(), HIDE_AFTER);
      return;
    }
    // Someone moving through the controls by keyboard gets twice as long; any key brings them back.
    if (!waited && this.el.querySelector('.player-top :focus-visible, .player-bottom :focus-visible')) {
      this.hideTimer = window.setTimeout(() => this.maybeHide(true), HIDE_AFTER);
      return;
    }
    hideTooltip();
    this.el.dataset.controls = 'hidden';
    this.renderer.setLift(0);
  }

  private onMenu(open: boolean, which: Popover) {
    if (open) {
      const other = which === this.subsPop ? this.settingsPop : this.subsPop;
      other.hide(false);
    }
    this.poke();
  }

  // ---------------------------------------------------------------- playback

  private togglePlay(flash = true) {
    const v = this.video;
    if (this.messageEl) return;
    if (v.paused || v.ended) void v.play().catch(() => {});
    else v.pause();
    if (flash) this.flash(v.paused ? Pause : Play);
  }

  private flash(node: IconNode) {
    this.flashEl.replaceChildren(icon(node));
    this.flashEl.dataset.run = 'false';
    void this.flashEl.offsetWidth; // restart the animation
    this.flashEl.dataset.run = 'true';
  }

  private drawPlay() {
    const paused = this.video.paused;
    this.playBtn.replaceChildren(icon(paused ? Play : Pause));
    this.playBtn.setAttribute('aria-label', paused ? 'Play' : 'Pause');
  }

  private drawTime() {
    const v = this.video;
    const d = Number.isFinite(v.duration) ? v.duration : 0;
    const t = v.currentTime;
    const remaining = this.host.settings.timeDisplay === 'remaining';
    this.timeBtn.textContent = d ? `${remaining ? '−' + clock(d - t) : clock(t)} / ${clock(d)}` : clock(t);
    if (d) {
      const ends = new Date(Date.now() + ((d - t) / (v.playbackRate || 1)) * 1000);
      this.endsEl.textContent = `Ends ${timeOfDay(ends)}`;
    }
  }

  /** `bar` and `key` seeks far from here offer a way back; `preview` is a drag in progress. */
  private seekTo(t: number, how: 'bar' | 'key' | 'preview' | 'restart' | 'back') {
    const v = this.video;
    const d = Number.isFinite(v.duration) ? v.duration : 0;
    const target = Math.max(0, d ? Math.min(d - 0.1, t) : t);
    const from = this.dragOrigin ?? v.currentTime;
    if (how === 'preview') {
      this.dragOrigin ??= v.currentTime;
      v.currentTime = target;
      return;
    }
    this.dragOrigin = null;
    v.currentTime = target;
    this.seekbar.setTime(target);
    this.drawTime();
    this.poke();
    if ((how === 'bar' || how === 'key') && Math.abs(target - from) > JUMP_BACK_THRESHOLD) {
      this.seekbar.setMark(from);
      this.showToast(`Jumped from ${clock(from)}`, { label: 'Go back', run: () => this.seekTo(from, 'back') }, 8000, () => this.seekbar.setMark(null));
    } else if (how === 'restart' || how === 'back') {
      this.seekbar.setMark(null);
      this.hideToast();
    }
  }

  private seekBy(delta: number) {
    const v = this.video;
    const d = Number.isFinite(v.duration) ? v.duration : Infinity;
    v.currentTime = Math.max(0, Math.min(d - 0.1, v.currentTime + delta));
    this.seekbar.setTime(v.currentTime);
    this.drawTime();
    this.osd(`${delta < 0 ? '−' : '+'}${Math.abs(delta)} s`, delta < 0 ? RotateCcw : RotateCw, clock(v.currentTime));
  }

  private setVolume(v: number, announce = true) {
    const s = this.host.settings;
    s.volume = Math.max(0, Math.min(2, Math.round(v * 100) / 100));
    s.muted = this.silent ? true : false;
    this.sound.setVolume(s.volume);
    this.sound.setMuted(s.muted);
    this.volume.set(s.volume, s.muted);
    this.host.saveSettings();
    if (announce) {
      const pct = Math.round(s.volume * 100);
      const boosted = pct > 100;
      this.osd(`Volume ${pct}%`, pct === 0 ? VolumeX : Volume2, boosted ? (this.sound.enhanced ? 'boosted' : "can't boost here") : undefined, boosted ? 'warning' : undefined);
    }
  }

  private toggleMute() {
    if (this.silent) return;
    const s = this.host.settings;
    s.muted = !s.muted;
    if (!s.muted && s.volume === 0) s.volume = 0.5;
    this.sound.setVolume(s.volume);
    this.sound.setMuted(s.muted);
    this.volume.set(s.volume, s.muted);
    this.host.saveSettings();
    this.osd(s.muted ? 'Muted' : `Volume ${Math.round(s.volume * 100)}%`, s.muted ? VolumeX : Volume2);
  }

  private setNightMode(on: boolean) {
    this.host.settings.nightMode = on;
    this.sound.setNightMode(on);
    this.host.saveSettings();
    this.osd(on ? 'Night mode on' : 'Night mode off', Moon, on ? 'loud scenes softer, quiet ones clearer' : undefined);
    this.settingsPop.refresh();
    this.drawBadges();
  }

  private setSpeed(rate: number) {
    this.video.playbackRate = rate;
    this.osd(`Speed ${rate}×`, Gauge);
  }

  private async toggleFullscreen() {
    const doc = this.el.ownerDocument;
    if (this.pip) return;
    try {
      if (doc.fullscreenElement) await doc.exitFullscreen();
      else await this.el.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      /* the browser refused (e.g. no user gesture); nothing changes */
    }
  }

  private onFullscreen = () => {
    const full = document.fullscreenElement === this.el;
    this.fullBtn.replaceChildren(icon(full ? Minimize : Maximize));
    this.fullBtn.setAttribute('aria-label', full ? 'Exit full screen' : 'Full screen');
  };

  /** Moves the whole player, subtitles included, into a floating window (Document Picture-in-Picture). */
  private async togglePip() {
    if (this.pip) {
      this.pip.win.close();
      return;
    }
    const dpip = window.documentPictureInPicture;
    if (!dpip) {
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await this.video.requestPictureInPicture();
      } catch {
        /* not available */
      }
      return;
    }
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    const ratio = this.video.videoWidth && this.video.videoHeight ? this.video.videoWidth / this.video.videoHeight : 16 / 9;
    const width = Math.min(720, Math.round(screen.availWidth * 0.4));
    let win: Window;
    try {
      win = await dpip.requestWindow({ width, height: Math.round(width / ratio) });
    } catch {
      return;
    }
    const base = win.document.createElement('base');
    base.href = location.href;
    win.document.head.append(base);
    for (const sheet of [...document.styleSheets]) {
      try {
        const style = win.document.createElement('style');
        style.textContent = [...sheet.cssRules].map((r) => r.cssText).join('\n');
        win.document.head.append(style);
      } catch {
        if (sheet.href) win.document.head.append(Object.assign(win.document.createElement('link'), { rel: 'stylesheet', href: sheet.href }));
      }
    }
    win.document.title = this.record.title;
    const placeholder = h(
      'div',
      { class: 'player pip-placeholder' },
      h(
        'div',
        { class: 'message' },
        h(
          'div',
          { class: 'message-card', 'data-tone': 'calm' },
          icon(PictureInPicture2),
          h('h2', {}, 'Playing in picture in picture'),
          h('p', {}, `${this.record.title} is in a floating window.`),
          h('div', { class: 'message-actions' }, h('button', { class: 'btn', 'data-variant': 'primary', type: 'button', onclick: () => win.close() }, 'Bring it back')),
        ),
      ),
    );
    this.el.replaceWith(placeholder);
    win.document.body.append(this.el);
    this.el.dataset.pip = 'true';
    this.pipBtn.setAttribute('aria-label', 'Back to the tab');
    this.attachKeys(win.document);
    this.pip = { win, placeholder };
    win.addEventListener('pagehide', () => {
      if (!this.pip) return;
      this.pip.placeholder.replaceWith(this.el);
      delete this.el.dataset.pip;
      this.pipBtn.setAttribute('aria-label', 'Picture in picture');
      this.pip = null;
      this.renderer.invalidate();
    });
  }

  // ---------------------------------------------------------------- feedback

  private osd(text: string, node?: IconNode, detail?: string, tone?: 'warning') {
    this.osdEl.replaceChildren(...(node ? [icon(node)] : []), h('span', {}, text), ...(detail ? [h('em', {}, detail)] : []));
    if (tone) this.osdEl.dataset.tone = tone;
    else delete this.osdEl.dataset.tone;
    this.osdEl.dataset.open = 'true';
    clearTimeout(this.osdTimer);
    this.osdTimer = window.setTimeout(() => (this.osdEl.dataset.open = 'false'), 1300);
  }

  private showToast(text: string, action?: { label: string; run: () => void }, ms = 7000, onGone?: () => void) {
    this.hideToast();
    const btn = action
      ? h('button', { class: 'btn', 'data-variant': 'secondary', type: 'button' }, action.label)
      : null;
    const el = h('div', { class: 'film-toast', role: 'status' }, h('span', {}, text), btn);
    btn?.addEventListener('click', () => {
      action!.run();
      this.hideToast();
    });
    this.el.append(el);
    this.toastEl = el;
    this.toastTimer = window.setTimeout(() => {
      el.dataset.leaving = 'true';
      window.setTimeout(() => {
        el.remove();
        if (this.toastEl === el) this.toastEl = null;
        onGone?.();
      }, 220);
    }, ms);
  }

  private hideToast() {
    clearTimeout(this.toastTimer);
    this.toastEl?.remove();
    this.toastEl = null;
  }

  private showMessage(m: Message) {
    this.clearMessage();
    this.video.pause();
    const actions = m.actions.map((a) => h('button', { class: 'btn', 'data-variant': a.variant, type: 'button', onclick: a.run }, a.label));
    this.messageEl = h(
      'div',
      { class: 'message', role: 'alertdialog', 'aria-labelledby': 'message-title' },
      h(
        'div',
        { class: 'message-card', 'data-tone': m.tone },
        icon(m.icon),
        h('h2', { id: 'message-title' }, m.title),
        h('p', {}, m.body),
        m.detail ? h('div', { class: 'detail u-truncate' }, m.detail) : null,
        h('div', { class: 'message-actions' }, ...actions),
      ),
    );
    this.el.append(this.messageEl);
    this.poke();
    actions[0]?.focus();
  }

  private clearMessage() {
    this.messageEl?.remove();
    this.messageEl = null;
  }

  private async onEnded() {
    await this.saveProgress(false, true);
    this.showMessage({
      tone: 'calm',
      icon: Clapperboard,
      title: "That's the end.",
      body: `${this.record.title} has finished.`,
      actions: [
        { label: 'Back to movies', variant: 'primary', run: () => this.host.close() },
        {
          label: 'Watch again',
          variant: 'secondary',
          run: () => {
            this.clearMessage();
            this.video.currentTime = 0;
            void this.video.play();
          },
        },
      ],
    });
  }

  private onMediaError() {
    const err = this.video.error;
    if (!err || this.messageEl) return;
    const notSupported = err.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED || err.code === MediaError.MEDIA_ERR_DECODE;
    this.showMessage({
      tone: 'danger',
      icon: notSupported ? FileX : CircleAlert,
      title: notSupported ? "Chrome can't play this file" : 'Playback stopped',
      body: notSupported
        ? "Chrome doesn't support something inside this file. Players like VLC or mpv can play almost anything."
        : 'Chrome hit a problem reading the file. It may be incomplete or damaged.',
      detail: err.message || this.file.name,
      actions: [{ label: 'Back to movies', variant: 'primary', run: () => this.host.close() }],
    });
  }

  private drawBadges() {
    this.subsBtn.querySelector('.badge')?.remove();
    if (this.active) this.subsBtn.append(h('span', { class: 'badge', 'aria-hidden': 'true' }));
    this.subsBtn.setAttribute('aria-label', this.active ? `Subtitles: ${this.active.source.label}` : 'Subtitles');
    this.settingsBtn.querySelector('.badge')?.remove();
    if (this.video.playbackRate !== 1 || this.host.settings.nightMode) this.settingsBtn.append(h('span', { class: 'badge', 'aria-hidden': 'true' }));
  }

  // ---------------------------------------------------------------- subtitles

  private async selectSubtitle(source: SubtitleSource | null, opts: { announce?: string; remember?: boolean } = {}) {
    const token = ++this.selectToken;
    this.active?.data.dispose();
    this.active = null;
    this.renderer.setTrack(null);
    const remember = opts.remember ?? true;
    if (!source) {
      if (opts.announce) this.osd('Subtitles off', Captions);
      if (remember) this.host.settings.subtitleLanguage = '';
      this.afterSubtitleChange(remember);
      return;
    }
    this.lastSource = source;
    let data: LoadedSubtitles;
    try {
      await this.cuesReady;
      data = await loadSubtitles(source, { file: this.file, mkv: this.info?.mkv, videoCues: this.videoCues, time: this.video.currentTime });
    } catch {
      if (token === this.selectToken) this.osd("Couldn't open those subtitles", CircleAlert);
      return;
    }
    if (token !== this.selectToken || this.destroyed) {
      data.dispose();
      return;
    }
    this.active = { source, data };
    let lastRefresh = 0;
    data.onchange = () => {
      this.renderer.invalidate();
      const progress = this.subsPop.el.querySelector('[data-progress]');
      if (data.progress < 1 && progress) progress.textContent = `Reading the file · ${Math.round(data.progress * 100)}%`;
      else if (performance.now() - lastRefresh > 500 || data.progress >= 1) {
        lastRefresh = performance.now();
        this.subsPop.refresh();
      }
    };
    this.renderer.setTrack(data);
    if (opts.announce) this.osd(`${opts.announce}: ${source.label}`, Captions);
    if (remember && source.language) this.host.settings.subtitleLanguage = source.language;
    this.afterSubtitleChange(remember);
  }

  private afterSubtitleChange(remember: boolean) {
    this.subsPop.refresh();
    this.drawBadges();
    if (remember) {
      this.host.saveSettings();
      void this.saveSubtitleChoice();
    }
  }

  private async saveSubtitleChoice() {
    const subtitle = { id: this.active?.source.id ?? '', delay: this.delay };
    const next = await movies.update(this.record.key, { subtitle });
    if (next) this.record = { ...this.record, subtitle };
  }

  private toggleSubtitles() {
    if (this.active) {
      void this.selectSubtitle(null, { announce: 'Subtitles' });
      return;
    }
    const lang = this.host.settings.subtitleLanguage;
    const pick = this.lastSource ?? this.sources.find((s) => lang && s.language === lang) ?? this.sources[0];
    if (pick) void this.selectSubtitle(pick, { announce: 'Subtitles' });
    else this.osd('This film has no subtitles yet', Captions, 'add a file from the subtitles menu');
  }

  private nudgeDelay(delta: number) {
    if (!this.active) {
      this.osd('Turn subtitles on first', Captions);
      return;
    }
    this.setDelay(Math.round((this.delay + delta) * 10) / 10);
    this.osd(this.delayText(), Captions);
  }

  private setDelay(seconds: number) {
    this.delay = seconds;
    this.renderer.setDelay(seconds);
    this.subsPop.refresh();
    void this.saveSubtitleChoice();
  }

  private delayText(): string {
    if (Math.abs(this.delay) < 0.05) return 'Subtitles on time';
    return `Subtitles ${Math.abs(this.delay).toFixed(1)} s ${this.delay > 0 ? 'later' : 'earlier'}`;
  }

  async addSubtitleFiles(picked: { file: File; handle?: FileSystemFileHandle }[]): Promise<void> {
    const movieBase = this.file.name.replace(/\.[^.]+$/, '');
    let first: SubtitleSource | null = null;
    const handles = [...this.record.sidecars];
    for (const { file, handle } of picked) {
      try {
        const getFile = handle ? () => handle.getFile() : async () => file;
        const { hash: _hash, ...d } = await describeSidecar(file, movieBase, getFile);
        const existing = this.sources.find((s) => s.id === d.id);
        if (existing) {
          first ??= existing;
          continue;
        }
        this.sources = disambiguate([...this.sources, d]);
        first ??= this.sources.find((s) => s.id === d.id) ?? null;
        if (handle && !handles.some((x) => x.name === handle.name)) handles.push({ name: handle.name, handle });
      } catch {
        this.osd(`Couldn't read ${file.name}`, CircleAlert);
      }
    }
    if (handles.length !== this.record.sidecars.length) {
      const next = await movies.update(this.record.key, { sidecars: handles });
      if (next) this.record = { ...this.record, sidecars: handles };
    }
    if (first) await this.selectSubtitle(first, { announce: 'Subtitles' });
    this.subsPop.refresh();
  }

  private renderSubsMenu(): Node[] {
    const active = this.active;
    const row = (key: string, title: string, detail: string | null, checked: boolean, run: () => void, progress = false) =>
      h(
        'button',
        { class: 'row', type: 'button', role: 'radio', 'aria-checked': String(checked), 'data-key': key, onclick: run },
        icon(Check, 'row-check'),
        h(
          'span',
          { class: 'row-text' },
          h('span', { class: 'row-title' }, title),
          detail ? h('span', { class: 'row-detail', 'data-progress': progress ? '' : null }, detail) : null,
        ),
      );

    const tracks = h(
      'div',
      { role: 'radiogroup', 'aria-label': 'Subtitle track' },
      row('off', 'Off', null, !active, () => void this.selectSubtitle(null)),
      ...this.sources.map((s) => {
        const isActive = active?.source.id === s.id;
        const loading = isActive && active!.data.progress < 1;
        const detail = loading ? `Reading the file · ${Math.round(active!.data.progress * 100)}%` : s.detail;
        return row(s.id, s.label, detail, isActive, () => void this.selectSubtitle(s), loading);
      }),
    );

    const add = h('button', { class: 'row', type: 'button', 'data-key': 'add' }, icon(Plus, 'row-icon'), h('span', { class: 'row-text' }, h('span', { class: 'row-title' }, 'Add from a file…')));
    add.addEventListener('click', async () => {
      const picked = await this.host.pickSubtitleFiles();
      if (picked.length) await this.addSubtitleFiles(picked);
    });

    const notes: Node[] = [];
    if (!this.sources.length) notes.push(h('p', { class: 'pop-note' }, 'This film has no subtitles yet. Add an SRT, VTT, ASS or Blu-ray SUP file.'));
    if (active?.data.error) notes.push(h('p', { class: 'pop-note', 'data-tone': 'danger' }, active.data.error));
    if (active?.data.hiddenAds) {
      const n = active.data.hiddenAds;
      notes.push(h('p', { class: 'pop-note' }, `Hid ${n} advert line${n > 1 ? 's' : ''} that came with the file.`));
    }
    if (active?.data.encoding && active.data.encoding !== 'UTF-8' && active.data.encoding !== 'UTF-16') {
      notes.push(h('p', { class: 'pop-note' }, `Text read as ${active.data.encoding}.`));
    }

    const sections: Node[] = [h('div', { class: 'pop-section' }, h('div', { class: 'pop-label' }, 'Subtitles'), tracks, add, ...notes)];

    if (active) {
      const minus = h('button', { type: 'button', 'aria-label': 'Show earlier', 'data-key': 'earlier' }, icon(Minus));
      const plus = h('button', { type: 'button', 'aria-label': 'Show later', 'data-key': 'later' }, icon(Plus));
      tooltip(minus, 'Show earlier', 'G');
      tooltip(plus, 'Show later', 'H');
      minus.addEventListener('click', () => this.setDelay(Math.round((this.delay - 0.1) * 10) / 10));
      plus.addEventListener('click', () => this.setDelay(Math.round((this.delay + 0.1) * 10) / 10));
      const value = Math.abs(this.delay) < 0.05 ? '0.0 s' : `${this.delay > 0 ? '+' : '−'}${Math.abs(this.delay).toFixed(1)} s`;
      const reset = h('button', { class: 'link', type: 'button', 'data-key': 'reset' }, 'Reset');
      reset.addEventListener('click', () => this.setDelay(0));
      sections.push(
        h(
          'div',
          { class: 'pop-section' },
          h(
            'div',
            { class: 'setting' },
            h(
              'div',
              { class: 'setting-text' },
              h('span', { class: 'setting-title' }, 'Timing'),
              h('span', { class: 'setting-detail' }, Math.abs(this.delay) < 0.05 ? 'Early or late? Shift them.' : this.delayText(), ' ', Math.abs(this.delay) >= 0.05 ? reset : null),
            ),
            h('div', { class: 'stepper' }, minus, h('output', { 'aria-live': 'polite' }, value), plus),
          ),
        ),
      );
    }

    const s = this.host.settings;
    const seg = <T extends string>(label: string, options: [T, string][], value: T, set: (v: T) => void) =>
      h(
        'div',
        { class: 'setting' },
        h('span', { class: 'setting-title' }, label),
        h(
          'div',
          { class: 'seg', role: 'radiogroup', 'aria-label': label },
          ...options.map(([v, text]) =>
            h('button', { type: 'button', role: 'radio', 'aria-checked': String(v === value), 'data-key': `${label}-${v}`, onclick: () => set(v) }, text),
          ),
        ),
      );
    const setStyle = () => {
      this.renderer.setStyle({ size: s.subtitleSize, background: s.subtitleBackground });
      this.host.saveSettings();
      this.subsPop.refresh();
    };
    sections.push(
      h(
        'div',
        { class: 'pop-section' },
        h('div', { class: 'pop-label' }, 'Style'),
        seg<SubtitleSize>('Size', [['S', 'S'], ['M', 'M'], ['L', 'L'], ['XL', 'XL']], s.subtitleSize, (v) => {
          s.subtitleSize = v;
          setStyle();
        }),
        seg<SubtitleBackground>('Background', [['shadow', 'Shadow'], ['box', 'Box']], s.subtitleBackground, (v) => {
          s.subtitleBackground = v;
          setStyle();
        }),
      ),
    );
    return sections;
  }

  private renderSettingsMenu(): Node[] {
    const rate = this.video.playbackRate;
    const speeds = h(
      'div',
      { class: 'seg', role: 'radiogroup', 'aria-label': 'Speed', style: 'width:100%;justify-content:space-between' },
      ...SPEEDS.map((sp) =>
        h('button', { type: 'button', role: 'radio', 'aria-checked': String(sp === rate), 'data-key': `speed-${sp}`, onclick: () => this.setSpeed(sp) }, `${sp}×`),
      ),
    );
    const night = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(this.host.settings.nightMode), 'aria-label': 'Night mode', 'data-key': 'night' });
    night.addEventListener('click', () => this.setNightMode(!this.host.settings.nightMode));
    const keys = h(
      'button',
      { class: 'row', type: 'button', 'data-key': 'keys' },
      icon(Keyboard, 'row-icon'),
      h('span', { class: 'row-text' }, h('span', { class: 'row-title' }, 'Keyboard shortcuts')),
      h('kbd', {}, '?'),
    );
    keys.addEventListener('click', () => {
      this.settingsPop.hide(false);
      openShortcuts(this.el);
    });

    const info = this.info;
    const facts: string[] = [];
    if (info?.video) facts.push(`${videoName(info.video)} · ${info.video.width}×${info.video.height}`);
    if (info?.audio[0]) facts.push(`${audioName(info.audio[0])} ${channelsLabel(info.audio[0].channels)}`.trim());
    if (info && info.audio.length > 1) facts.push(`${info.audio.length} audio tracks; Chrome plays the first`);

    return [
      h('div', { class: 'pop-section' }, h('div', { class: 'pop-label' }, 'Speed'), h('div', { style: 'padding: 0 10px 8px' }, speeds)),
      h(
        'div',
        { class: 'pop-section' },
        h(
          'div',
          { class: 'setting' },
          h(
            'div',
            { class: 'setting-text' },
            h('span', { class: 'setting-title' }, 'Night mode'),
            h('span', { class: 'setting-detail' }, 'Softens loud scenes, lifts quiet dialogue'),
          ),
          night,
        ),
        keys,
      ),
      h(
        'div',
        { class: 'pop-section' },
        h('div', { class: 'pop-label' }, 'This file'),
        h('p', { class: 'pop-note u-mono', style: 'word-break: break-all' }, this.file.name),
        ...facts.map((f) => h('p', { class: 'pop-note' }, f)),
      ),
    ];
  }

  // ---------------------------------------------------------------- keyboard

  private attachKeys(doc: Document) {
    doc.addEventListener('keydown', this.onKey);
    doc.addEventListener('keyup', this.onKeyUp);
  }

  private detachKeys(doc: Document) {
    doc.removeEventListener('keydown', this.onKey);
    doc.removeEventListener('keyup', this.onKeyUp);
  }

  private onKeyUp = (e: KeyboardEvent) => {
    // Space always means play/pause, even when a control has focus; stop the button from also clicking.
    if (e.key === ' ' && (e.target as HTMLElement).closest?.('.player-bottom, .player-top')) e.preventDefault();
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (target.closest?.('.pop, dialog, input, textarea')) return;
    const doc = this.el.ownerDocument;
    if (doc.querySelector('dialog[open]')) return;
    const v = this.video;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    let handled = true;
    switch (key) {
      case ' ':
      case 'k':
        this.togglePlay();
        break;
      case 'ArrowLeft':
        this.seekBy(-5);
        break;
      case 'ArrowRight':
        this.seekBy(5);
        break;
      case 'j':
        this.seekBy(-10);
        break;
      case 'l':
        this.seekBy(10);
        break;
      case 'ArrowUp': {
        const s = this.host.settings;
        const now = s.muted ? 0 : s.volume;
        const next = Math.round((now + 0.05) * 100) / 100;
        // Holding the key stops at 100%; a fresh press goes on into boost.
        if (now <= 1 && next > 1 && e.repeat) this.osd('Volume 100%', Volume2, 'press again to boost');
        else this.setVolume(Math.min(2, next));
        break;
      }
      case 'ArrowDown': {
        const s = this.host.settings;
        this.setVolume(Math.max(0, Math.round(((s.muted ? 0 : s.volume) - 0.05) * 100) / 100));
        break;
      }
      case 'm':
        this.toggleMute();
        break;
      case 'f':
        void this.toggleFullscreen();
        break;
      case 'p':
        void this.togglePip();
        break;
      case 'c':
        this.toggleSubtitles();
        break;
      case 'g':
        this.nudgeDelay(-0.1);
        break;
      case 'h':
        this.nudgeDelay(0.1);
        break;
      case 'n':
        this.setNightMode(!this.host.settings.nightMode);
        break;
      case '<':
      case '>': {
        const i = SPEEDS.indexOf(v.playbackRate);
        const at = i < 0 ? SPEEDS.indexOf(1) : i;
        this.setSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, at + (key === '>' ? 1 : -1)))]!);
        break;
      }
      case 'Home':
        this.seekTo(0, 'key');
        break;
      case 'End':
        this.seekTo(v.duration - 1, 'key');
        break;
      case '?':
        openShortcuts(this.el);
        break;
      default:
        if (/^[0-9]$/.test(key) && Number.isFinite(v.duration)) this.seekTo((Number(key) / 10) * v.duration, 'key');
        else handled = false;
    }
    if (handled) {
      e.preventDefault();
      this.poke();
    }
  };

  // ---------------------------------------------------------------- saving and teardown

  private async saveProgress(withStill: boolean, ended = false) {
    const v = this.video;
    const d = v.duration;
    if (!Number.isFinite(d) || d <= 0 || this.messageEl) return;
    this.lastSave = performance.now();
    const t = v.currentTime;
    // Into the credits counts as finished: the film leaves "Continue watching".
    const finished = ended || t > d - Math.min(420, d * 0.06);
    const patch: Partial<MovieRecord> = { position: finished ? 0 : t, finished, duration: d };
    if (t > 60 || finished) patch.watchedAt = Date.now();
    if (withStill && !finished && t > 30) {
      // A near-black frame says nothing; the poster stands in for it.
      const still = await captureFrame(v, 640, 22).catch(() => null);
      if (still) patch.stillAt = still;
    }
    await movies.update(this.record.key, patch).catch(() => {});
  }

  private onPageHide = () => void this.saveProgress(false);
  private onVisibility = () => {
    if (document.visibilityState === 'hidden') void this.saveProgress(false);
  };

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    await this.saveProgress(!this.video.ended);
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.pip?.win.close();
    clearTimeout(this.hideTimer);
    clearTimeout(this.osdTimer);
    clearTimeout(this.toastTimer);
    clearInterval(this.endsTimer);
    this.detachKeys(document);
    document.removeEventListener('fullscreenchange', this.onFullscreen);
    window.removeEventListener('pagehide', this.onPageHide);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    this.active?.data.dispose();
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    this.sound.dispose();
    URL.revokeObjectURL(this.url);
    if (this.artworkUrl) URL.revokeObjectURL(this.artworkUrl);
    hideTooltip();
    if (navigator.mediaSession) {
      navigator.mediaSession.metadata = null;
      for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto'] as MediaSessionAction[]) {
        try {
          navigator.mediaSession.setActionHandler(a, null);
        } catch {
          /* ignore */
        }
      }
    }
    this.el.remove();
  }
}
