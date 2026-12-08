// The timeline: played, buffered, chapter gaps, a hover time with the chapter's name, and a marker for
// "where you jumped from". Dragging previews by seeking at a calm rate; release commits.

import { clock, h, spoken } from './dom.ts';

export interface SeekbarOptions {
  /** `commit` is false while dragging (preview), true on release, click or key. */
  onSeek: (time: number, commit: boolean) => void;
}

export class Seekbar {
  readonly el: HTMLDivElement;
  private track: HTMLDivElement;
  private played: HTMLDivElement;
  private buffered: HTMLDivElement;
  private hover: HTMLDivElement;
  private gaps: HTMLDivElement;
  private mark: HTMLDivElement;
  private thumb: HTMLDivElement;
  private tip: HTMLDivElement;
  private tipTime: HTMLSpanElement;
  private tipChapter: HTMLElement;
  private duration = 0;
  private time = 0;
  private chapters: { time: number; title: string }[] = [];
  private dragging = false;
  private lastPreview = 0;
  private opts: SeekbarOptions;

  constructor(opts: SeekbarOptions) {
    this.opts = opts;
    this.buffered = h('div', { class: 'seek-buffered' });
    this.hover = h('div', { class: 'seek-hover' });
    this.played = h('div', { class: 'seek-played' });
    this.gaps = h('div', { class: 'seek-gaps' });
    this.track = h('div', { class: 'seek-track' }, this.buffered, this.hover, this.played, this.gaps);
    this.mark = h('div', { class: 'seek-mark', hidden: true });
    this.thumb = h('div', { class: 'seek-thumb' });
    this.tipTime = h('span');
    this.tipChapter = h('small');
    this.tip = h('div', { class: 'seek-tip', 'aria-hidden': 'true' }, this.tipTime, this.tipChapter);
    this.el = h(
      'div',
      { class: 'seek', role: 'slider', tabindex: 0, 'aria-label': 'Position in the film', 'aria-valuemin': 0 },
      this.track,
      this.mark,
      this.thumb,
      this.tip,
    );
    this.el.addEventListener('pointerdown', this.onDown);
    this.el.addEventListener('pointermove', this.onMove);
    this.el.addEventListener('keydown', this.onKey);
  }

  setDuration(d: number): void {
    this.duration = Number.isFinite(d) ? d : 0;
    this.el.setAttribute('aria-valuemax', String(Math.round(this.duration)));
    this.drawGaps();
    this.draw();
  }

  setChapters(chapters: { time: number; title: string }[]): void {
    this.chapters = chapters.filter((c) => c.time > 1);
    this.drawGaps();
  }

  setTime(t: number): void {
    if (this.dragging) return;
    this.time = t;
    this.draw();
  }

  setBuffered(ranges: TimeRanges): void {
    if (!this.duration) return;
    // The buffered range that contains the playhead is the one that matters.
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= this.time + 0.5 && ranges.end(i) >= this.time) {
        this.buffered.style.left = `${(ranges.start(i) / this.duration) * 100}%`;
        this.buffered.style.width = `${((ranges.end(i) - ranges.start(i)) / this.duration) * 100}%`;
        return;
      }
    }
    this.buffered.style.width = '0';
  }

  /** A marker at the time you jumped from, or null to remove it. */
  setMark(t: number | null): void {
    this.mark.hidden = t === null || !this.duration;
    if (t !== null && this.duration) this.mark.style.left = `${(t / this.duration) * 100}%`;
  }

  chapterAt(t: number): string {
    let title = '';
    for (const c of this.chapters) {
      if (c.time > t) break;
      title = c.title;
    }
    return title;
  }

  private draw() {
    const p = this.duration ? Math.min(1, this.time / this.duration) : 0;
    this.played.style.width = `${p * 100}%`;
    this.thumb.style.left = `${p * 100}%`;
    this.el.setAttribute('aria-valuenow', String(Math.round(this.time)));
    this.el.setAttribute('aria-valuetext', `${spoken(this.time)} of ${spoken(this.duration)}`);
  }

  private drawGaps() {
    if (!this.duration || this.chapters.length > 80) {
      this.gaps.replaceChildren();
      return;
    }
    this.gaps.replaceChildren(...this.chapters.map((c) => h('i', { style: `left:${(c.time / this.duration) * 100}%` })));
  }

  private timeAt(clientX: number): number {
    const r = this.el.getBoundingClientRect();
    const p = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    return p * this.duration;
  }

  private showTip(clientX: number, t: number) {
    const r = this.el.getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, clientX - r.left));
    this.tipTime.textContent = clock(t);
    const chapter = this.chapterAt(t);
    this.tipChapter.textContent = chapter && !/^chapter\s*\d+$/i.test(chapter) ? chapter : '';
    this.tipChapter.hidden = !this.tipChapter.textContent;
    const half = this.tip.offsetWidth / 2;
    this.tip.style.left = `${Math.max(half - 6, Math.min(r.width - half + 6, x))}px`;
    this.hover.style.width = `${(t / Math.max(1, this.duration)) * 100}%`;
  }

  private onMove = (e: PointerEvent) => {
    if (!this.duration) return;
    const t = this.timeAt(e.clientX);
    this.showTip(e.clientX, t);
    if (this.dragging) {
      this.time = t;
      this.draw();
      const now = performance.now();
      if (now - this.lastPreview > 140) {
        this.lastPreview = now;
        this.opts.onSeek(t, false);
      }
    }
  };

  private onDown = (e: PointerEvent) => {
    if (!this.duration || e.button !== 0) return;
    e.preventDefault();
    this.el.setPointerCapture(e.pointerId);
    this.dragging = true;
    this.el.dataset.dragging = 'true';
    this.onMove(e);
    const up = (ev: PointerEvent) => {
      this.el.removeEventListener('pointerup', up);
      this.el.removeEventListener('pointercancel', up);
      this.dragging = false;
      this.el.dataset.dragging = 'false';
      const t = this.timeAt(ev.clientX);
      this.time = t;
      this.draw();
      this.opts.onSeek(t, true);
    };
    this.el.addEventListener('pointerup', up);
    this.el.addEventListener('pointercancel', up);
  };

  private onKey = (e: KeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -5, ArrowRight: 5, PageDown: -60, PageUp: 60 };
    let t: number | null = null;
    if (e.key in step) t = this.time + step[e.key]!;
    else if (e.key === 'Home') t = 0;
    else if (e.key === 'End') t = Math.max(0, this.duration - 1);
    if (t === null) return;
    e.preventDefault();
    e.stopPropagation();
    this.opts.onSeek(Math.max(0, Math.min(this.duration, t)), true);
  };
}
