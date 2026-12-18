import { describe, expect, it } from 'vitest';
import {
  buildAudioArgs,
  buildScaleFilter,
  buildTaskProgress,
  buildVideoArgs,
} from '../../server/ffmpeg.js';

describe('FFmpeg argument builders (spawn arrays, never shell strings)', () => {
  it('targets 720p short side, 4 Mbps and fast-start H.264/AAC MP4 for a silent source correctly', () => {
    const args = buildVideoArgs({
      sourcePath: 'C:\\素材 目录\\剪辑 01.mp4',
      start: 1.25,
      duration: 2.5,
      config: { resolution: '720p', bitrate: '4', container: 'mp4' },
      hasAudio: true,
      outputPath: 'C:\\输出 目录\\out.mp4',
    });
    expect(args).toContain('-ss');
    expect(args[args.indexOf('-ss') + 1]).toBe('1.250000');
    expect(args[args.indexOf('-t') + 1]).toBe('2.500000');
    expect(args[args.indexOf('-i') + 1]).toBe('C:\\素材 目录\\剪辑 01.mp4');
    expect(args).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']));
    expect(args).toEqual(expect.arrayContaining(['-b:v', '4M', '-maxrate', '4.8M', '-bufsize', '8M']));
    expect(args).toEqual(expect.arrayContaining(['-c:a', 'aac', '-b:a', '128k']));
    const vf = args[args.indexOf('-vf') + 1];
    expect(vf).toContain('min(iw,720)');
    expect(vf).toContain('min(ih,720)');
    expect(vf).toContain('2*floor');
    expect(vf).not.toContain('force_original_aspect_ratio=increase');
  });

  it('uses real VP9/Opus for WebM and never passes audio options for silent sources', () => {
    const webm = buildVideoArgs({
      sourcePath: '/tmp/source with space.mp4',
      start: 0,
      duration: 1,
      config: { resolution: '480p', bitrate: 'auto', container: 'webm' },
      hasAudio: true,
      outputPath: '/tmp/out.webm',
    });
    expect(webm).toEqual(expect.arrayContaining(['-c:v', 'libvpx-vp9', '-c:a', 'libopus', '-b:a', '96k', '-b:v', '0', '-crf', '32']));
    expect(webm).toEqual(expect.arrayContaining(['-row-mt', '1', '-f', 'webm']));
    expect(webm[webm.indexOf('-vf') + 1]).toContain('min(iw,480)');

    const silent = buildVideoArgs({
      sourcePath: '/tmp/silent.mp4',
      start: 0,
      duration: 1,
      config: { resolution: 'source', bitrate: 'auto', container: 'mp4' },
      hasAudio: false,
      outputPath: '/tmp/out.mp4',
    });
    expect(silent).toContain('-an');
    expect(silent).not.toContain('0:a:0?');
    expect(silent).not.toContain('-c:a');
    expect(silent).toEqual(expect.arrayContaining(['-crf', '21']));
  });

  it('builds each audio-only format with the promised codec and bitrate', () => {
    const base = { sourcePath: '/tmp/素材.mp4', start: 0.5, duration: 2, outputPath: '/tmp/a' };
    const mp3 = buildAudioArgs({ ...base, format: 'mp3' });
    expect(mp3).toEqual(expect.arrayContaining(['-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3']));
    const m4a = buildAudioArgs({ ...base, format: 'm4a' });
    expect(m4a).toEqual(expect.arrayContaining(['-c:a', 'aac', '-b:a', '192k', '-f', 'ipod', '-movflags', '+faststart']));
    const wav = buildAudioArgs({ ...base, format: 'wav' });
    expect(wav).toEqual(expect.arrayContaining(['-c:a', 'pcm_s16le', '-f', 'wav']));
    for (const args of [mp3, m4a, wav]) {
      expect(args).toContain('-vn');
      expect(args).toContain('-map');
      expect(args).toContain('0:a:0');
    }
  });

  it('keeps source dimensions even without scaling and never lets target resolution enlarge a clip', () => {
    expect(buildScaleFilter('source')).toBe('scale=trunc(iw/2)*2:trunc(ih/2)*2');
    for (const [preset, target] of [['1080p', 1080], ['720p', 720], ['480p', 480]] as const) {
      const filter = buildScaleFilter(preset);
      // The only way scale can pick a dimension is min(source, target) plus even rounding.
      expect(filter).toContain(`2*floor(min(iw,${target})/2)`);
      expect(filter).toContain(`2*floor(min(ih,${target})/2)`);
      expect(filter).not.toContain('increase');
    }
  });

  it('maps FFmpeg phase output onto bounded real task progress', () => {
    expect(buildTaskProgress({ phaseIndex: 0, phaseCount: 1, fraction: 0 })).toBe(0);
    expect(buildTaskProgress({ phaseIndex: 0, phaseCount: 1, fraction: 0.5 })).toBe(48);
    expect(buildTaskProgress({ phaseIndex: 0, phaseCount: 1, fraction: 1 })).toBe(96);
    expect(buildTaskProgress({ phaseIndex: 0, phaseCount: 2, fraction: 0.5 })).toBe(24);
    expect(buildTaskProgress({ phaseIndex: 1, phaseCount: 2, fraction: 0.5 })).toBe(72);
    expect(buildTaskProgress({ phaseIndex: 1, phaseCount: 2, fraction: 9 })).toBe(96);
    expect(buildTaskProgress({ phaseIndex: 0, phaseCount: 1, fraction: -3 })).toBe(0);
  });
});
