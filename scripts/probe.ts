// Dev tool: print what the player's container readers see in a file.
// Usage: node scripts/probe.ts <file>...
import { fileSource } from './node-source.ts';
import { BlobReader } from '../src/media/reader.ts';
import { probe, resolutionLabel, channelsLabel, videoName, audioName } from '../src/media/probe.ts';

for (const file of process.argv.slice(2)) {
  const r = new BlobReader(await fileSource(file));
  const t0 = performance.now();
  const info = await probe(r);
  const ms = (performance.now() - t0).toFixed(1);
  console.log(`\n${file.split('/').pop()}  (${ms} ms)`);
  console.log(`  ${info.container}, ${(info.duration / 60).toFixed(1)} min, ${info.chapters.length} chapters`);
  if (info.video) console.log(`  video: ${videoName(info.video)} ${info.video.width}x${info.video.height} → ${resolutionLabel(info.video)}`);
  for (const a of info.audio) console.log(`  audio: ${audioName(a)} ${channelsLabel(a.channels)} [${a.language}]`);
  for (const s of info.subtitles) console.log(`  subtitle: #${s.number} ${s.codecId} ${s.language} "${s.name}" default=${s.isDefault}`);
}
