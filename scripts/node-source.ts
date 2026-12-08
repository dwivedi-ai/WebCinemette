// Node's fs.openAsBlob wraps sizes above 4 GiB (Node 22), so dev scripts read files through a handle instead.
import { open } from 'node:fs/promises';
import type { ByteSource } from '../src/media/reader.ts';

export async function fileSource(path: string): Promise<ByteSource & { close(): Promise<void> }> {
  const fh = await open(path, 'r');
  const { size } = await fh.stat();
  return {
    size,
    close: () => fh.close(),
    slice(start: number, end: number) {
      return {
        async arrayBuffer() {
          const buf = Buffer.alloc(Math.max(0, Math.min(end, size) - start));
          await fh.read(buf, 0, buf.length, start);
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer;
        },
      };
    },
  };
}
