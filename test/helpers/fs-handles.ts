// Just enough of the File System Access API over Node's fs to run the folder scanner on real folders.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

interface FakeFile {
  name: string;
  size: number;
}

export function fileHandle(path: string, name: string, opts: { unreadable?: Set<string> } = {}): FileSystemFileHandle {
  return {
    kind: 'file',
    name,
    async getFile(): Promise<FakeFile> {
      if (opts.unreadable?.has(name)) throw new DOMException('A requested file could not be read', 'NotReadableError');
      return { name, size: statSync(path).size };
    },
  } as unknown as FileSystemFileHandle;
}

/** A directory handle for `path`. Names in `unreadable` throw on getFile, like a file without permission. */
export function dirHandle(path: string, opts: { unreadable?: Set<string> } = {}): FileSystemDirectoryHandle {
  const name = path.split('/').pop()!;
  return {
    kind: 'directory',
    name,
    async *values() {
      for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const child = join(path, entry.name);
        yield entry.isDirectory() ? dirHandle(child, opts) : fileHandle(child, entry.name, opts);
      }
    },
  } as unknown as FileSystemDirectoryHandle;
}
