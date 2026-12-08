// Dev tool: decode an MKV's PGS track and summarise it. Usage: node scripts/pgs-check.ts <file.mkv> [track]
import { fileSource } from './node-source.ts';
import { BlobReader } from '../src/media/reader.ts';
import { probeMkv, scanBlocks, type MkvBlock } from '../src/media/mkv.ts';
import { PgsDecoder, blockSegments, type PgsSet } from '../src/subs/pgs.ts';

const r = new BlobReader(await fileSource(process.argv[2]!));
const info = (await probeMkv(r))!;
const track = info.tracks.find((t) => t.number === Number(process.argv[3] ?? 3))!;
const blocks: MkvBlock[] = [];
const ac = new AbortController();
// The first ~10 minutes is enough to check decoding.
await scanBlocks(r, info, [track], { onBlock: (b) => { blocks.push(b); if (b.time > 600) ac.abort(); }, signal: ac.signal }).catch(() => {});
const dec = new PgsDecoder();
const sets: PgsSet[] = [];
for (const b of blocks) {
  const s = dec.decode(b.time, blockSegments(b.data));
  if (s) sets.push(s);
}
const shown = sets.filter((s) => s.items.length);
console.log(`${blocks.length} blocks → ${sets.length} sets, ${shown.length} with bitmaps, ${sets.length - shown.length} clears`);
for (const s of shown.slice(0, 5)) {
  const visible = s.items.map((i) => { let n = 0; for (let k = 3; k < 1024; k += 4) if (i.palette[k]) n++; return `${i.width}x${i.height}@${i.x},${i.y} (${n} visible colours, ${i.rle.length}B)`; });
  console.log(`  ${s.time.toFixed(3)}s frame ${s.frameWidth}x${s.frameHeight}: ${visible.join(' + ')}`);
}
