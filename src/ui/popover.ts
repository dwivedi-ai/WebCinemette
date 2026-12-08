// A panel anchored to a button: opens above the control bar, closes on Esc or an outside press, and
// returns focus to its button. Arrow keys move between rows; Tab moves through every control.

import { h } from './dom.ts';

export class Popover {
  readonly el: HTMLDivElement;
  readonly trigger: HTMLButtonElement;
  private render: () => Node[];
  private onToggle: (open: boolean) => void;
  isOpen = false;

  constructor(container: HTMLElement, trigger: HTMLButtonElement, label: string, render: () => Node[], onToggle: (open: boolean) => void) {
    this.trigger = trigger;
    this.render = render;
    this.onToggle = onToggle;
    this.el = h('div', { class: 'pop', role: 'dialog', 'aria-label': label, hidden: true });
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.addEventListener('click', () => this.toggle());
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    container.append(this.el);
  }

  toggle(): void {
    if (this.isOpen) this.hide();
    else this.show();
  }

  show(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.el.replaceChildren(...this.render());
    this.el.hidden = false;
    this.trigger.setAttribute('aria-expanded', 'true');
    const doc = this.el.ownerDocument;
    doc.addEventListener('pointerdown', this.outside, true);
    this.onToggle(true);
    const target = this.el.querySelector<HTMLElement>('[aria-checked="true"]') ?? this.focusables()[0];
    target?.focus({ preventScroll: true });
  }

  hide(returnFocus = true): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.hidden = true;
    this.trigger.setAttribute('aria-expanded', 'false');
    this.el.ownerDocument.removeEventListener('pointerdown', this.outside, true);
    this.onToggle(false);
    if (returnFocus) {
      this.trigger.dataset.quietFocus = 'true'; // no tooltip for focus that only came back
      this.trigger.focus({ preventScroll: true });
    }
  }

  /** Re-renders in place, keeping focus on the same row when it still exists. */
  refresh(): void {
    if (!this.isOpen) return;
    const active = this.el.ownerDocument.activeElement as HTMLElement | null;
    const key = active && this.el.contains(active) ? active.dataset.key : undefined;
    const scroll = this.el.scrollTop;
    this.el.replaceChildren(...this.render());
    this.el.scrollTop = scroll;
    if (key) this.el.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }

  private outside = (e: PointerEvent) => {
    const t = e.target as Node;
    if (!this.el.contains(t) && !this.trigger.contains(t)) this.hide(false);
  };

  private focusables(): HTMLElement[] {
    return [...this.el.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]')];
  }

  private onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.hide();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const list = this.focusables().filter((el) => el.classList.contains('row'));
      const i = list.indexOf(this.el.ownerDocument.activeElement as HTMLElement);
      if (i < 0 && !list.length) return;
      e.preventDefault();
      e.stopPropagation();
      const next = list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length];
      next?.focus({ preventScroll: false });
    } else if (e.key === ' ' || e.key === 'Enter' || e.key.startsWith('Arrow')) {
      e.stopPropagation(); // the player's shortcuts don't fire while a menu has focus
    }
  }
}
