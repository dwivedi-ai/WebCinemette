// Volume, 0–200%. The right half of the slider is boost, shown in amber. Dragging pauses at 100% for a
// moment, so a boost is always a deliberate choice.

import { Volume1, Volume2, VolumeX } from 'lucide';
import { h, icon, tooltip } from './dom.ts';

export interface VolumeOptions {
  onChange: (volume: number) => void;
  onToggleMute: () => void;
}

const LATCH = 0.07;

export class VolumeControl {
  readonly el: HTMLDivElement;
  private button: HTMLButtonElement;
  private slider: HTMLDivElement;
  private fill: HTMLDivElement;
  private boost: HTMLDivElement;
  private thumb: HTMLDivElement;
  private volume = 1;
  private muted = false;
  private opts: VolumeOptions;

  constructor(opts: VolumeOptions) {
    this.opts = opts;
    this.button = h('button', { class: 'film-btn', type: 'button' });
    tooltip(this.button, () => (this.muted ? 'Unmute' : 'Mute'), 'M');
    this.button.addEventListener('click', () => opts.onToggleMute());
    this.fill = h('div', { class: 'volume-fill' });
    this.boost = h('div', { class: 'volume-boost' });
    this.thumb = h('div', { class: 'volume-thumb' });
    this.slider = h(
      'div',
      { class: 'volume-slider', role: 'slider', tabindex: 0, 'aria-label': 'Volume', 'aria-valuemin': 0, 'aria-valuemax': 200 },
      h('div', { class: 'volume-track' }, this.fill, this.boost),
      h('div', { class: 'volume-notch' }),
      this.thumb,
    );
    tooltip(this.slider, 'Volume · right half boosts', '↑ ↓');
    this.el = h('div', { class: 'volume' }, this.button, this.slider);
    this.slider.addEventListener('pointerdown', this.onDown);
    this.slider.addEventListener('wheel', this.onWheel, { passive: false });
    this.slider.addEventListener('keydown', this.onKey);
  }

  set(volume: number, muted: boolean): void {
    this.volume = volume;
    this.muted = muted;
    const shown = muted ? 0 : volume;
    const p = shown / 2;
    this.fill.style.width = `${Math.min(p, 0.5) * 100}%`;
    this.boost.style.width = `${Math.max(0, p - 0.5) * 100}%`;
    this.thumb.style.left = `${p * 100}%`;
    this.el.dataset.boosted = String(!muted && volume > 1.001);
    const pct = Math.round(volume * 100);
    this.slider.setAttribute('aria-valuenow', String(muted ? 0 : pct));
    this.slider.setAttribute('aria-valuetext', muted ? 'Muted' : pct > 100 ? `Boosted to ${pct}%` : `${pct}%`);
    this.button.replaceChildren(icon(muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2));
    this.button.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  }

  private valueAt(clientX: number, from: number): number {
    const r = this.slider.getBoundingClientRect();
    let v = Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * 2;
    // Crossing 100% from below holds at 100% until the pointer has clearly moved on.
    if (from <= 1 && v > 1 && v < 1 + LATCH) v = 1;
    return Math.round(v * 100) / 100;
  }

  private onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    this.slider.setPointerCapture(e.pointerId);
    const start = this.muted ? 0 : this.volume;
    const move = (ev: PointerEvent) => this.opts.onChange(this.valueAt(ev.clientX, start));
    move(e);
    const up = () => {
      this.slider.removeEventListener('pointermove', move);
      this.slider.removeEventListener('pointerup', up);
      this.slider.removeEventListener('pointercancel', up);
    };
    this.slider.addEventListener('pointermove', move);
    this.slider.addEventListener('pointerup', up);
    this.slider.addEventListener('pointercancel', up);
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.05 : -0.05;
    this.opts.onChange(Math.max(0, Math.min(2, Math.round(((this.muted ? 0 : this.volume) + step) * 100) / 100)));
  };

  private onKey = (e: KeyboardEvent) => {
    const steps: Record<string, number> = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05, PageUp: 0.2, PageDown: -0.2 };
    if (!(e.key in steps)) return;
    e.preventDefault();
    e.stopPropagation();
    const next = Math.max(0, Math.min(2, Math.round(((this.muted ? 0 : this.volume) + steps[e.key]!) * 100) / 100));
    this.opts.onChange(next);
  };
}
