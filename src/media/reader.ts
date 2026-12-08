// Random access over a File/Blob without loading it into memory. Small reads are served from one
// read-ahead window, so walking a container's element headers costs a handful of slices, not thousands.

const WINDOW = 256 * 1024;

/** What a reader needs from its source: a File or Blob in the browser, a file handle in dev scripts. */
export interface ByteSource {
  readonly size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

export class BlobReader {
  readonly size: number;
  private blob: ByteSource;
  private winStart = -1;
  private win: Uint8Array = new Uint8Array(0);

  constructor(blob: ByteSource) {
    this.blob = blob;
    this.size = blob.size;
  }

  /** Bytes [offset, offset + length), clamped to the end of the file. */
  async bytes(offset: number, length: number): Promise<Uint8Array> {
    const end = Math.min(offset + length, this.size);
    if (offset >= end) return new Uint8Array(0);
    if (this.winStart >= 0 && offset >= this.winStart && end <= this.winStart + this.win.length) {
      return this.win.subarray(offset - this.winStart, end - this.winStart);
    }
    if (end - offset > WINDOW) {
      return new Uint8Array(await this.blob.slice(offset, end).arrayBuffer());
    }
    this.winStart = offset;
    this.win = new Uint8Array(await this.blob.slice(offset, Math.min(offset + WINDOW, this.size)).arrayBuffer());
    return this.win.subarray(0, end - offset);
  }
}

export async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
