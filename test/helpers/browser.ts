// Shared setup for the browser tests: a production build served on a free port, and headless Chrome.
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { build, preview, type PreviewServer } from 'vite';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const FIXTURES = `${ROOT}test/fixtures`;
export const ARTIFACTS = `${ROOT}.test-artifacts`;

/**
 * Google Chrome, not Chromium: Chromium builds usually lack H.264 and AAC, which most films use.
 * Set CHROME_PATH to use a specific binary.
 */
export function findChrome(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return candidates.find((p): p is string => !!p && existsSync(p)) ?? null;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

export interface Harness {
  url: string;
  browser: Browser;
  close(): Promise<void>;
}

export async function startHarness(chrome: string): Promise<Harness> {
  const outDir = `${ARTIFACTS}/e2e-dist`;
  await build({ root: ROOT, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  const port = await freePort();
  const server: PreviewServer = await preview({ root: ROOT, logLevel: 'warn', build: { outDir }, preview: { port, strictPort: true, host: '127.0.0.1' } });
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--no-first-run',
      '--no-default-browser-check',
      // CI runners (Ubuntu 24.04+) block the sandbox's user namespaces.
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
  });
  return {
    url: `http://127.0.0.1:${port}/`,
    browser,
    async close() {
      await browser.close();
      await server.close();
    },
  };
}

export interface TestPage {
  page: Page;
  /** Console errors and uncaught exceptions seen so far. */
  problems: string[];
  close(): Promise<void>;
}

/** A page in its own browser context, so every test starts with an empty library. */
export async function openApp(h: Harness): Promise<TestPage> {
  const context = await h.browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1280, height: 760 });
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e instanceof Error ? e.message : String(e)}`));
  await page.goto(h.url, { waitUntil: 'load' });
  await page.waitForSelector('.home');
  return { page, problems, close: () => context.close() };
}

/** Drops files or folders onto the window, the way a person drags them from the file manager. */
export async function drop(page: Page, paths: string[]): Promise<void> {
  const client = await page.createCDPSession();
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    await client.send('Input.dispatchDragEvent', { type, x: 640, y: 380, data });
  }
  await client.detach();
}

export const texts = (page: Page, selector: string) =>
  page.$$eval(selector, (els) => els.map((e) => (e.textContent ?? '').trim()));

/** Clicks through script: the player's controls fade out, and a hidden control can't take a real click. */
export const click = (page: Page, selector: string) =>
  page.$eval(selector, (el) => (el as HTMLElement).click());

export const waitForPlaying = (page: Page, after = 0.2) =>
  page.waitForFunction((t) => {
    const v = document.querySelector('video');
    return !!v && !v.paused && v.currentTime > t;
  }, { timeout: 10000 }, after);

export const seek = (page: Page, time: number) =>
  page.evaluate((t) => {
    const v = document.querySelector('video')!;
    return new Promise<void>((resolve) => {
      v.addEventListener('seeked', () => resolve(), { once: true });
      v.currentTime = t;
    });
  }, time);

export async function failureShot(page: Page, name: string): Promise<void> {
  mkdirSync(ARTIFACTS, { recursive: true });
  await page.screenshot({ path: `${ARTIFACTS}/${name.replace(/[^\w-]+/g, '-')}.png` }).catch(() => {});
}
