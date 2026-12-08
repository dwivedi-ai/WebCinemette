// Minimal EBML (Matroska/WebM) element reading. Spec: RFC 8794 and the Matroska element table.

import type { BlobReader } from './reader.ts';

export interface Element {
  id: number;
  /** Data size in bytes; -1 when the element declares an unknown size (live-streamed clusters). */
  size: number;
  start: number;
  dataStart: number;
  /** End of the element's data, or the end of the file for unknown sizes. */
  end: number;
}

/** Reads a variable-length integer. `keepMarker` keeps the length bits, which is how IDs are written. */
export function readVint(buf: Uint8Array, pos: number, keepMarker: boolean): { value: number; length: number } | null {
  const first = buf[pos];
  if (first === undefined || first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (!(first & mask)) {
    length++;
    mask >>= 1;
  }
  if (pos + length > buf.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  let allOnes = value === mask - 1;
  for (let i = 1; i < length; i++) {
    const b = buf[pos + i]!;
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  if (!keepMarker && allOnes) value = -1;
  return { value, length };
}

export async function readElement(r: BlobReader, offset: number): Promise<Element | null> {
  const head = await r.bytes(offset, 12);
  const id = readVint(head, 0, true);
  if (!id) return null;
  const size = readVint(head, id.length, false);
  if (!size) return null;
  const dataStart = offset + id.length + size.length;
  const end = size.value < 0 ? r.size : Math.min(dataStart + size.value, r.size);
  return { id: id.value, size: size.value, start: offset, dataStart, end };
}

/** Child elements of [start, end), read one header at a time. Stops at the first unreadable header. */
export async function* children(r: BlobReader, start: number, end: number): AsyncGenerator<Element> {
  let pos = start;
  while (pos < end) {
    const el = await readElement(r, pos);
    if (!el) return;
    yield el;
    if (el.size < 0) return;
    pos = el.end;
  }
}

/** The same walk over bytes already in memory (an element's whole payload). */
export function* childrenOf(buf: Uint8Array, start = 0, end = buf.length): Generator<Element> {
  let pos = start;
  while (pos < end) {
    const id = readVint(buf, pos, true);
    if (!id) return;
    const size = readVint(buf, pos + id.length, false);
    if (!size || size.value < 0) return;
    const dataStart = pos + id.length + size.length;
    const elEnd = Math.min(dataStart + size.value, end);
    yield { id: id.value, size: size.value, start: pos, dataStart, end: elEnd };
    pos = elEnd;
  }
}

export function uint(buf: Uint8Array, el: Element): number {
  let v = 0;
  for (let i = el.dataStart; i < el.end; i++) v = v * 256 + buf[i]!;
  return v;
}

export function float(buf: Uint8Array, el: Element): number {
  const view = new DataView(buf.buffer, buf.byteOffset + el.dataStart, el.end - el.dataStart);
  if (el.size === 4) return view.getFloat32(0);
  if (el.size === 8) return view.getFloat64(0);
  return 0;
}

export function str(buf: Uint8Array, el: Element): string {
  return new TextDecoder().decode(buf.subarray(el.dataStart, el.end)).replace(/\0+$/, '');
}

export function bin(buf: Uint8Array, el: Element): Uint8Array {
  return buf.subarray(el.dataStart, el.end);
}
