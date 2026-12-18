import { describe, expect, it } from 'vitest';
import {
  buildArtifactFilename,
  buildZipFilename,
  dedupeFilenames,
  sanitizeDisplayName,
  sanitizeFileComponent,
  sourceBasename,
} from '../../server/naming.js';

describe('safe readable artifact filenames', () => {
  it('builds the documented readable pattern with Chinese, spaces and index', () => {
    expect(
      buildArtifactFilename({
        sourceOriginalName: '我的 假期（终版）.mp4',
        index: 1,
        segmentName: '海边 日落',
        kind: 'video',
        format: 'mp4',
      }),
    ).toBe('我的 假期(终版)_01_海边 日落_video.mp4');
    expect(
      buildArtifactFilename({
        sourceOriginalName: 'trip.mp4',
        index: 12,
        segmentName: 'intro',
        kind: 'audio',
        format: 'mp3',
      }),
    ).toBe('trip_12_intro_audio.mp3');
  });

  it('strips path separators, control characters, trailing dots and Windows reserved names', () => {
    const cleaned = sanitizeFileComponent('..\\..\\CON:<>|?*\u0000  ');
    expect(cleaned).not.toMatch(/[\\/:<>|?*\u0000]/);
    expect(cleaned.startsWith('.')).toBe(false);
    expect(sanitizeFileComponent('CON')).toBe('_CON');
    expect(sanitizeFileComponent('   ')).toBe('素材');
    expect(sourceBasename('C:\\Users\\demo\\素材 01.MP4')).toBe('素材 01');
    expect(sourceBasename('a/b/c.mp4')).toBe('c');
  });

  it('never produces a path traversal or duplicate entry names for repeated segment names', () => {
    const names = [1, 2, 3].map((index) =>
      buildArtifactFilename({
        sourceOriginalName: '../../secret.mp4',
        index,
        segmentName: '../同名/片段',
        kind: 'video',
        format: 'mp4',
      }),
    );
    for (const name of names) {
      expect(name).not.toContain('/');
      expect(name).not.toContain('\\');
      expect(name).not.toContain('..');
    }
    expect(new Set(names).size).toBe(3);
    expect(dedupeFilenames(['a.mp4', 'A.MP4', 'b.mp4'])).toEqual(['a.mp4', 'A_2.MP4', 'b.mp4']);
  });

  it('keeps display names bounded and readable without changing extension semantics', () => {
    expect(sanitizeDisplayName('  我的\n视频  ')).toBe('我的 视频');
    expect(sanitizeDisplayName('', '未命名视频')).toBe('未命名视频');
    expect(Array.from(sanitizeDisplayName('长'.repeat(300))).length).toBe(180);
  });

  it('marks partial ZIP names explicitly', () => {
    expect(buildZipFilename('素材.mp4', true)).toBe('素材_交付_部分完成.zip');
    expect(buildZipFilename('素材.mp4', false)).toBe('素材_交付_全部完成.zip');
  });
});
