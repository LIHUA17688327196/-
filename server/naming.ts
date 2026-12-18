import path from 'node:path';
import type { ArtifactFormat, ArtifactKind } from '../shared/types.js';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeDisplayName(input: string, fallback = '未命名视频'): string {
  const normalized = String(input ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (normalized || fallback).slice(0, 180);
}

/**
 * Makes a readable component safe for both Windows/macOS/Linux filenames and
 * ZIP entries. Never touches media bytes — only the suggested display name.
 */
export function sanitizeFileComponent(input: string, fallback = '素材', maxLength = 64): string {
  let cleaned = String(input ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/_{2,}/g, '_')
    .replace(/^[.\s_]+|[.\s_]+$/g, '');
  cleaned = Array.from(cleaned).slice(0, maxLength).join('').replace(/[.\s]+$/g, '');
  if (!cleaned) return fallback;
  if (WINDOWS_RESERVED.test(cleaned)) cleaned = `_${cleaned}`;
  return cleaned;
}

export function sourceBasename(originalName: string): string {
  // Handle both POSIX and Windows separators because browser upload names vary.
  const base = String(originalName ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
  const withoutExtension = base.replace(/\.[^.]+$/, '');
  return sanitizeFileComponent(withoutExtension || base, '素材', 48);
}

export function extensionOf(name: string): string {
  const match = /\.([a-zA-Z0-9]{1,8})$/.exec(name.trim());
  return match ? `.${match[1].toLowerCase()}` : '';
}

const FORMAT_EXTENSION: Record<ArtifactFormat, string> = {
  mp4: 'mp4',
  webm: 'webm',
  mp3: 'mp3',
  m4a: 'm4a',
  wav: 'wav',
};

export interface ArtifactFilenameParts {
  sourceOriginalName: string;
  index: number;
  segmentName: string;
  kind: ArtifactKind;
  format: ArtifactFormat;
}

/** e.g. 原素材名_01_片段名_video.mp4 */
export function buildArtifactFilename(parts: ArtifactFilenameParts): string {
  const base = sourceBasename(parts.sourceOriginalName);
  const index = String(parts.index).padStart(2, '0');
  const segment = sanitizeFileComponent(parts.segmentName, '片段', 40);
  const extension = FORMAT_EXTENSION[parts.format];
  return `${base}_${index}_${segment}_${parts.kind}.${extension}`;
}

/**
 * ZIP entries cannot contain two identical names. Our per-index naming is
 * already unique; this guard keeps future changes safe without touching bytes.
 */
export function dedupeFilenames(filenames: string[]): string[] {
  const seen = new Map<string, number>();
  return filenames.map((filename) => {
    const key = filename.toLowerCase();
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    if (count === 0) return filename;
    const extension = path.extname(filename);
    const stem = filename.slice(0, filename.length - extension.length);
    return `${stem}_${count + 1}${extension}`;
  });
}

export function buildZipFilename(originalName: string, partial: boolean): string {
  const base = sourceBasename(originalName);
  return `${base}_交付_${partial ? '部分完成' : '全部完成'}.zip`;
}
