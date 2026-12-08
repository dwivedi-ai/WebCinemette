// Draws the active subtitle over the picture. Text is real DOM in Geist (selectable, crisp at any size);
// picture subtitles are drawn on a canvas, mapped from their Blu-ray frame onto the film's actual rect.

import { decodeItem, type PgsItem, type PgsSet } from './pgs.ts';
import type { LoadedSubtitles } from './tracks.ts';
import type { TextCue } from './text.ts';

export type SubtitleSize = 'S' | 'M' | 'L' | 'XL';
export type SubtitleBackground = 'shadow' | 'box';

export interface SubtitleStyle {
  size: SubtitleSize;
  background: SubtitleBackground;
}

const SIZE_FACTOR: Record<SubtitleSize, number> = { S: 0.8, M: 1, L: 1.2, XL: 1.45 };

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where object-fit: contain puts a w×h video inside the stage. */
export function pictureRect(stageW: number, stageH: number, videoW: number, videoH: number): Rect {
  if (!videoW || !videoH) return { x: 0, y: 0, width: stageW, height: stageH };
  const scale = Math.min(stageW / videoW, stageH / videoH);
  const width = videoW * scale;
  const height = videoH * scale;
  return { x: (stageW - width) / 2, y: (stageH - height) / 2, width, height };
}

export class SubtitleRenderer {
  private root: HTMLElement;
  private video: HTMLVideoElement;
  private textLayer: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private track: LoadedSubtitles | null = null;
  private delay = 0;
  private style: SubtitleStyle = { size: 'M', background: 'shadow' };
  private lift = 0;
  private lastKey = '';
  private lastVersion = -1;
  private dirty = true;
  private bitmaps = new Map<PgsItem, HTMLCanvasElement>();

  constructor(root: HTMLElement, video: HTMLVideoElement) {
    this.root = root;
    this.video = video;
    this.textLayer = document.createElement('div');
    this.textLayer.className = 'subs-text';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'subs-picture';
    this.canvas.setAttribute('aria-hidden', 'true');
    root.append(this.canvas, this.textLayer);
  }

  setTrack(track: LoadedSubtitles | null): void {
    this.track = track;
    this.bitmaps.clear();
    this.invalidate();
  }

  /** Seconds to show subtitles later (positive) or earlier (negative). */
  setDelay(seconds: number): void {
    this.delay = seconds;
    this.invalidate();
  }

  setStyle(style: SubtitleStyle): void {
    this.style = style;
    this.root.dataset.background = style.background;
    this.invalidate();
  }

  /** Height at the bottom of the stage taken by visible controls; subtitles rise above it. */
  setLift(px: number): void {
    if (px === this.lift) return;
    this.lift = px;
    this.invalidate();
  }

  invalidate(): void {
    this.dirty = true;
  }

  update(): void {
    const track = this.track;
    const t = this.video.currentTime - this.delay;
    if (!track) {
      if (this.lastKey) this.clear();
      return;
    }
    if (track.version !== this.lastVersion) {
      this.lastVersion = track.version;
      this.dirty = true;
    }
    if (track.kind === 'text') {
      const cues = track.activeText(t);
      const key = cues.map((c) => `${c.start}:${c.end}`).join('|');
      if (key !== this.lastKey || this.dirty) this.drawText(cues, key);
    } else {
      const set = track.activeSet(t);
      const key = set ? String(set.time) : '';
      if (key !== this.lastKey || this.dirty) this.drawPicture(set, key);
    }
    this.dirty = false;
  }

  private clear() {
    this.textLayer.replaceChildren();
    const ctx = this.canvas.getContext('2d');
    ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.lastKey = '';
  }

  private stage() {
    const w = this.root.clientWidth;
    const h = this.root.clientHeight;
    return { w, h, pic: pictureRect(w, h, this.video.videoWidth, this.video.videoHeight) };
  }

  private drawText(cues: TextCue[], key: string) {
    this.lastKey = key;
    const ctx = this.canvas.getContext('2d');
    ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const { h, pic } = this.stage();
    const fontSize = Math.max(14, Math.min(h * 0.04, pic.width * 0.032) * SIZE_FACTOR[this.style.size]);
    this.textLayer.style.setProperty('--subs-size', `${fontSize}px`);
    const margin = Math.max(pic.height * 0.06, fontSize * 0.8);
    const bottomEdge = Math.min(pic.y + pic.height - margin, h - this.lift - fontSize * 0.6);
    const topEdge = Math.max(pic.y + margin, 12);
    const bottom = cues.filter((c) => !c.top);
    const top = cues.filter((c) => c.top);
    const block = (list: TextCue[], position: 'top' | 'bottom') => {
      const el = document.createElement('div');
      el.className = 'subs-block';
      el.style.left = `${pic.x + pic.width * 0.05}px`;
      el.style.width = `${pic.width * 0.9}px`;
      if (position === 'bottom') el.style.bottom = `${h - bottomEdge}px`;
      else el.style.top = `${topEdge}px`;
      for (const cue of list) {
        for (const line of cue.lines) {
          const row = document.createElement('div');
          row.className = 'subs-line';
          const span = document.createElement('span');
          span.innerHTML = line; // sanitised to <i>, <b>, <u> by the parser
          row.append(span);
          el.append(row);
        }
      }
      return el;
    };
    const blocks: HTMLElement[] = [];
    if (bottom.length) blocks.push(block(bottom, 'bottom'));
    if (top.length) blocks.push(block(top, 'top'));
    this.textLayer.replaceChildren(...blocks);
  }

  private drawPicture(set: PgsSet | null, key: string) {
    this.lastKey = key;
    this.textLayer.replaceChildren();
    const { w, h, pic } = this.stage();
    const dpr = window.devicePixelRatio || 1;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const ctx = this.canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!set) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    // The Blu-ray frame (often 1920×1080 with letterbox bars) is centred on the film at the film's width.
    const s = pic.width / set.frameWidth;
    const frameTop = pic.y + pic.height / 2 - (set.frameHeight * s) / 2;
    const f = SIZE_FACTOR[this.style.size];
    for (const item of set.items) {
      const bmp = this.bitmap(item);
      const crop = item.crop ?? { x: 0, y: 0, width: item.width, height: item.height };
      const dw = crop.width * s * f;
      const dh = crop.height * s * f;
      const cx = pic.x + (item.x + crop.width / 2) * s;
      const bottomY = frameTop + (item.y + crop.height) * s;
      let y = bottomY - dh;
      y = Math.min(y, h - this.lift - dh - 8);
      y = Math.max(y, 4);
      const x = Math.max(4, Math.min(cx - dw / 2, w - dw - 4));
      ctx.drawImage(bmp, crop.x, crop.y, crop.width, crop.height, x, y, dw, dh);
    }
  }

  private bitmap(item: PgsItem): HTMLCanvasElement {
    let c = this.bitmaps.get(item);
    if (!c) {
      c = document.createElement('canvas');
      c.width = item.width;
      c.height = item.height;
      c.getContext('2d')!.putImageData(decodeItem(item), 0, 0);
      this.bitmaps.set(item, c);
      if (this.bitmaps.size > 24) this.bitmaps.delete(this.bitmaps.keys().next().value!);
    }
    return c;
  }
}
