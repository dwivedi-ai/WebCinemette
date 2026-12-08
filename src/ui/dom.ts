import { createElement as lucide, type IconNode } from 'lucide';

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;

/** Creates an element. `on*` attributes become listeners; `true` booleans become empty attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function icon(node: IconNode, className?: string): SVGElement {
  const svg = lucide(node);
  svg.setAttribute('aria-hidden', 'true');
  svg.removeAttribute('class');
  if (className) svg.setAttribute('class', className);
  return svg;
}

/** 1:02:05 or 2:05. */
export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return hh ? `${hh}:${two(mm)}:${two(ss)}` : `${mm}:${two(ss)}`;
}

/** "2 h 40 min", "47 min", "under a minute". */
export function duration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 1) return 'under a minute';
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  if (!hh) return `${mm} min`;
  return mm ? `${hh} h ${mm} min` : `${hh} h`;
}

/** Spoken form for screen readers: "42 minutes 10 seconds". */
export function spoken(seconds: number): string {
  const s = Math.floor(Math.max(0, seconds));
  const parts: string[] = [];
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (hh) parts.push(`${hh} hour${hh > 1 ? 's' : ''}`);
  if (mm) parts.push(`${mm} minute${mm > 1 ? 's' : ''}`);
  if (ss || !parts.length) parts.push(`${ss} second${ss !== 1 ? 's' : ''}`);
  return parts.join(' ');
}

const wallClock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function timeOfDay(date: Date): string {
  return wallClock.format(date);
}

// ---------- Tooltips: label plus shortcut, shown on hover and keyboard focus ----------

let tip: HTMLDivElement | null = null;
let tipTimer = 0;

export function tooltip(el: HTMLElement, label: string | (() => string), key?: string | (() => string)): void {
  const text = () => (typeof label === 'function' ? label() : label);
  const keyText = () => (typeof key === 'function' ? key() : key);
  if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', text());
  const show = () => {
    clearTimeout(tipTimer);
    tipTimer = window.setTimeout(() => {
      const doc = el.ownerDocument;
      if (!tip || tip.ownerDocument !== doc) {
        tip?.remove();
        tip = doc.createElement('div');
        tip.className = 'tooltip';
        tip.setAttribute('role', 'tooltip');
      }
      const k = keyText();
      tip.replaceChildren(doc.createTextNode(text()), ...(k ? [Object.assign(doc.createElement('kbd'), { textContent: k })] : []));
      (el.closest('.player') ?? doc.body).append(tip);
      const r = el.getBoundingClientRect();
      const t = tip.getBoundingClientRect();
      const vw = doc.documentElement.clientWidth;
      const above = r.top - t.height - 10;
      tip.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - t.width / 2, vw - t.width - 8))}px`;
      tip.style.top = `${above > 8 ? above : r.bottom + 10}px`;
      tip.dataset.open = 'true';
    }, 450);
  };
  const hide = () => {
    clearTimeout(tipTimer);
    if (tip) tip.dataset.open = 'false';
  };
  el.addEventListener('pointerenter', show);
  el.addEventListener('pointerleave', hide);
  el.addEventListener('pointerdown', hide);
  el.addEventListener('focus', () => {
    if (el.dataset.quietFocus) delete el.dataset.quietFocus;
    else if (el.matches(':focus-visible')) show();
  });
  el.addEventListener('blur', hide);
}

export function hideTooltip(): void {
  clearTimeout(tipTimer);
  if (tip) tip.dataset.open = 'false';
}
