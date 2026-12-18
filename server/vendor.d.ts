declare module 'ffprobe-static' {
  const value: { path: string; version?: string };
  export default value;
}

declare module 'archiver' {
  import type { Transform } from 'node:stream';
  export class ZipArchive extends Transform {
    constructor(options?: { zlib?: { level?: number } });
    file(filepath: string, data?: { name?: string }): this;
    append(source: Buffer | string, data?: { name?: string }): this;
    finalize(): Promise<void>;
    abort(): void;
  }
}
