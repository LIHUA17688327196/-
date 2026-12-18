import { randomUUID } from 'node:crypto';

/**
 * Short, URL-safe internal IDs. 80 random bits are ample for a single-user
 * temporary workspace, and short directory names keep Windows FFmpeg child
 * processes comfortably below MAX_PATH even when the data directory is deep.
 */
export function shortId(prefix: string): string {
  return `${prefix}${randomUUID().replaceAll('-', '').slice(0, 20)}`;
}
