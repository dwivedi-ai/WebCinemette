// Reads one embedded subtitle track out of a Matroska file, off the main thread. It starts at the cluster
// nearest the playhead (so the line on screen now arrives first), runs to the end, then covers the start.

import { scanBlocks, type MkvInfo, type MkvTrack } from '../media/mkv.ts';
import { BlobReader } from '../media/reader.ts';

export interface ScanRequest {
  file: File;
  info: MkvInfo;
  track: MkvTrack;
  from: number;
}

export interface ScanBlock {
  time: number;
  duration?: number;
  data: Uint8Array<ArrayBuffer>;
}

export type ScanMessage =
  | { type: 'blocks'; pass: 0 | 1; blocks: ScanBlock[] }
  | { type: 'progress'; value: number }
  | { type: 'done' }
  | { type: 'error'; message: string };

const post = (msg: ScanMessage, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<ScanRequest>) => {
  const { file, info, track, from } = e.data;
  const r = new BlobReader(file);
  const total = Math.max(1, r.size - info.segmentStart);
  let before = 0;
  let batch: ScanBlock[] = [];
  let lastFlush = performance.now();
  let flushes = 0;
  let pass: 0 | 1 = 0;

  const flush = () => {
    if (!batch.length) return;
    post({ type: 'blocks', pass, blocks: batch }, batch.map((b) => b.data.buffer));
    batch = [];
    lastFlush = performance.now();
    flushes++;
  };
  const onBlock = (b: { time: number; duration?: number; data: Uint8Array }) => {
    batch.push({ time: b.time, duration: b.duration, data: b.data.slice() });
    // The first batch goes out quickly so the current line shows; later ones are grouped.
    if (performance.now() - lastFlush > (flushes === 0 ? 120 : 400)) flush();
  };
  const onProgress = (bytes: number) => post({ type: 'progress', value: Math.min(1, (before + bytes) / total) });

  try {
    await scanBlocks(r, info, [track], { from, onBlock, onProgress });
    flush();
    before = r.size - from;
    if (from > info.segmentStart) {
      pass = 1;
      await scanBlocks(r, info, [track], { from: info.segmentStart, to: from, onBlock, onProgress });
      flush();
    }
    post({ type: 'done' });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
