// The app in real (headless) Chrome, driven the way a person uses it: drop films, play, pick subtitles.
// Every scenario starts with an empty library; any console error or uncaught exception fails it.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Page } from 'puppeteer-core';
import {
  click, drop, failureShot, findChrome, FIXTURES, openApp, seek, startHarness, texts, waitForPlaying,
  type Harness,
} from '../helpers/browser.ts';

const QUIET_DIR = `${FIXTURES}/Quiet Short (2021)`;
const QUIET = `${QUIET_DIR}/Quiet Short (2021).mp4`;
const QUIET_EN = `${QUIET_DIR}/Quiet Short (2021).en.srt`;
const CHAPTERED = `${FIXTURES}/Chaptered Film (2022).mkv`;
const LONG = `${FIXTURES}/Long Walk (2019).mp4`;
const AC3 = `${FIXTURES}/Test Pattern AC3 (2020).mkv`;
const XVID = `${FIXTURES}/Old Xvid Film (1999).mkv`;
const NOTES = `${FIXTURES}/notes.txt`;

const chrome = findChrome();
if (!chrome && process.env.CI) throw new Error('Google Chrome not found: set CHROME_PATH');
const skip = chrome ? false : 'Google Chrome not found (set CHROME_PATH to run the browser tests)';

let h: Harness;

/** One scenario on a fresh page; screenshot on failure, and no console errors allowed. */
function scenario(name: string, run: (page: Page) => Promise<void>) {
  it(name, async () => {
    const t = await openApp(h);
    try {
      await run(t.page);
      assert.deepEqual(t.problems, [], 'console errors');
    } catch (err) {
      await failureShot(t.page, `failed-${name}`);
      throw err;
    } finally {
      await t.close();
    }
  });
}

const openSubtitles = async (page: Page) => {
  await click(page, '.film-btn[aria-label^="Subtitles"]');
  await page.waitForSelector('.pop .row');
};
const chooseSubtitle = (page: Page, title: string) =>
  page.evaluate((title) => {
    [...document.querySelectorAll<HTMLElement>('.pop .row')].find((r) => r.querySelector('.row-title')?.textContent === title)!.click();
  }, title);
const waitForCue = (page: Page, text: string) =>
  page.waitForFunction((text) => [...document.querySelectorAll('.subs-line')].some((l) => l.textContent?.trim() === text), { timeout: 8000 }, text);

describe('in Chrome', { skip }, () => {
  before(async () => {
    h = await startHarness(chrome!);
  });
  after(() => h?.close());

  scenario('a dropped folder lists its film, with details and a poster', async (page) => {
    await drop(page, [QUIET_DIR]);
    await page.waitForSelector('.toast');
    assert.deepEqual(await texts(page, '.toast-title'), ['Found 1 film in “Quiet Short (2021)”']);
    assert.deepEqual(await texts(page, '.card .card-title'), ['Quiet Short']);
    // Details and the poster are read from the file in the background.
    await page.waitForSelector('.card-art img', { timeout: 10000 });
    const [meta] = await texts(page, '.card .card-meta');
    // Three subtitle files, one a duplicate of another: two to choose from.
    assert.match(meta!, /^2021 · under a minute · 180p · 2 subtitles$/);
  });

  scenario('plays, names subtitles by language, and shows the chosen one', async (page) => {
    await drop(page, [QUIET_DIR]);
    await page.waitForSelector('.card');
    await click(page, '.card');
    await waitForPlaying(page);

    await openSubtitles(page);
    await page.waitForFunction(() => document.querySelectorAll('.pop .row[role="radio"]').length === 3);
    assert.deepEqual(await texts(page, '.pop .row[role="radio"] .row-title'), ['Off', 'English', 'Spanish']);
    await chooseSubtitle(page, 'English');
    await seek(page, 2);
    await waitForCue(page, 'Hello from the subtitles');

    // K pauses, like YouTube.
    await page.keyboard.press('Escape');
    await page.keyboard.press('k');
    await page.waitForFunction(() => document.querySelector('video')!.paused);
  });

  scenario('a subtitle dropped onto a playing film is added and shown', async (page) => {
    await drop(page, [QUIET]);
    await waitForPlaying(page);
    await drop(page, [QUIET_EN]);
    await page.waitForFunction(() => document.querySelector('.osd')?.textContent === 'Subtitles: English');
    await seek(page, 2);
    await waitForCue(page, 'Hello from the subtitles');
  });

  scenario('built-in subtitles and chapters of a Matroska file', async (page) => {
    await drop(page, [CHAPTERED]);
    await waitForPlaying(page);
    // Two chapters: one gap on the seek bar, at the start of the second.
    await page.waitForFunction(() => document.querySelectorAll('.seek-gaps > *').length === 1);
    await openSubtitles(page);
    await page.waitForFunction(() => [...document.querySelectorAll('.pop .row-detail')].some((d) => d.textContent === 'Built in'));
    await chooseSubtitle(page, 'English');
    await seek(page, 2);
    await waitForCue(page, 'Built into the file');
  });

  scenario('leaving mid-film keeps your place, and coming back resumes it', async (page) => {
    await drop(page, [LONG]);
    await waitForPlaying(page, 0);
    await seek(page, 80); // resume needs > 30 s watched and > 60 s left (of 150)
    await click(page, '.player-back');
    await page.waitForSelector('.card[data-kind="resume"]');
    assert.deepEqual(await texts(page, '.card[data-kind="resume"] .card-meta'), ['1 min left']);

    await click(page, '.card[data-kind="resume"]');
    await page.waitForSelector('.film-toast');
    const [toast] = await texts(page, '.film-toast');
    assert.match(toast!, /^Resumed at 1:20/);
    assert.ok(toast!.includes('Start over'));
  });

  scenario('the end of a film says so, and the library marks it watched', async (page) => {
    await drop(page, [QUIET]);
    await waitForPlaying(page);
    await page.evaluate(() => {
      const v = document.querySelector('video')!;
      v.currentTime = v.duration - 0.3;
    });
    await page.waitForSelector('.message-card');
    assert.deepEqual(await texts(page, '.message-card h2'), ["That's the end."]);
    await click(page, '.message-card .btn[data-variant="primary"]');
    await page.waitForSelector('.card-badge');
    assert.deepEqual(await texts(page, '.card-badge'), ['Watched']);
  });

  scenario('AC3 sound is explained up front, with a way to watch anyway', async (page) => {
    await drop(page, [AC3]);
    await page.waitForSelector('.message-card');
    assert.deepEqual(await texts(page, '.message-card h2'), ["Chrome can't play this file's sound"]);
    assert.deepEqual(await texts(page, '.message-card .btn'), ['Play without sound', 'Back to movies']);
    await click(page, '.message-card .btn[data-variant="primary"]');
    await waitForPlaying(page);
    assert.equal(await page.$('.message-card'), null);
  });

  scenario('Xvid video is explained, with no dead end', async (page) => {
    await drop(page, [XVID]);
    await page.waitForSelector('.message-card');
    assert.deepEqual(await texts(page, '.message-card h2'), ["Chrome can't play this file's picture"]);
    await click(page, '.message-card .btn');
    await page.waitForSelector('.home');
  });

  scenario('several films dropped at once: the first plays, the rest are added', async (page) => {
    await drop(page, [QUIET, CHAPTERED]);
    await waitForPlaying(page);
    await page.waitForFunction(() => document.querySelector('.toast-title')?.textContent === 'Added 1 more film to your movies');
    await click(page, '.player-back');
    await page.waitForSelector('.card');
    assert.deepEqual(await texts(page, '.card .card-title'), ['Chaptered Film', 'Quiet Short']);
  });

  scenario('a file that is not a film says so', async (page) => {
    await drop(page, [NOTES]);
    await page.waitForSelector('.toast');
    assert.deepEqual(await texts(page, '.toast-title'), ['Nothing to play there']);
    assert.equal(await page.$('.player'), null);
  });
});
