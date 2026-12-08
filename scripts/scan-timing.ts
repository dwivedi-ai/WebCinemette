// Dev tool: time a full subtitle scan. Usage: node scripts/scan-timing.ts <file.mkv>
import { fileSource } from './node-source.ts';
import { BlobReader } from '../src/media/reader.ts';
import { probeMkv, scanBlocks, type MkvBlock } from '../src/media/mkv.ts';

const r = new BlobReader(await fileSource(process.argv[2]!));
const info = (await probeMkv(r))!;
const subs = info.tracks.filter((t) => t.kind === 'subtitle');
const blocks: MkvBlock[] = [];
const t0 = performance.now();
await scanBlocks(r, info, subs, { onBlock: (b) => blocks.push(b) });
const ms = performance.now() - t0;
console.log(`${blocks.length} blocks in ${(ms / 1000).toFixed(1)} s (${(r.size / 1e6 / (ms / 1000)).toFixed(0)} MB/s)`);
for (const t of subs) {
  const mine = blocks.filter((b) => b.track === t.number);
  console.log(`track ${t.number}: ${mine.length} blocks, ${(mine.reduce((s, b) => s + b.data.length, 0) / 1e6).toFixed(1)} MB`);
}
