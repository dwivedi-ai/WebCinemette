// The "?" sheet. Shortcuts follow the players people already know (YouTube's J/K/L, VLC's G/H), so
// nothing has to be learned twice.

import { X } from 'lucide';
import { h, icon } from './dom.ts';

const GROUPS: { title: string; rows: [string, string[]][] }[] = [
  {
    title: 'Playback',
    rows: [
      ['Play or pause', ['Space', 'K']],
      ['Back or forward 5 seconds', ['←', '→']],
      ['Back or forward 10 seconds', ['J', 'L']],
      ['Jump to 0–90%', ['0', '–', '9']],
      ['Slower or faster', ['<', '>']],
      ['Full screen', ['F']],
      ['Picture in picture', ['P']],
    ],
  },
  {
    title: 'Sound',
    rows: [
      ['Volume up or down', ['↑', '↓']],
      ['Mute', ['M']],
      ['Night mode', ['N']],
    ],
  },
  {
    title: 'Subtitles',
    rows: [
      ['Subtitles on or off', ['C']],
      ['Show subtitles earlier', ['G']],
      ['Show subtitles later', ['H']],
    ],
  },
  {
    title: 'Elsewhere',
    rows: [
      ['These shortcuts', ['?']],
      ['Close a menu', ['Esc']],
    ],
  },
];

export function openShortcuts(container: HTMLElement): HTMLDialogElement {
  const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close' }, icon(X));
  const dialog = h(
    'dialog',
    { class: 'dialog', 'aria-labelledby': 'keys-title' },
    h('div', { class: 'dialog-head' }, h('h2', { class: 'dialog-title', id: 'keys-title' }, 'Keyboard shortcuts'), close),
    h(
      'div',
      { class: 'dialog-body' },
      h(
        'div',
        { class: 'keys' },
        ...GROUPS.map((g) =>
          h(
            'div',
            { class: 'keys-group' },
            h('h3', {}, g.title),
            ...g.rows.map(([label, keys]) =>
              h('div', { class: 'keys-row' }, h('span', {}, label), h('span', {}, ...keys.map((k) => (k === '–' ? h('span', { class: 'u-muted' }, '–') : h('kbd', {}, k))))),
            ),
          ),
        ),
      ),
    ),
  );
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener('keydown', (e) => e.stopPropagation());
  container.append(dialog);
  dialog.showModal();
  return dialog;
}
