import { describe, expect, it } from 'vitest';
import { makeProject } from '../helpers/domain.js';
import { computeConfigSignature, validateProject } from '../../server/validation.js';

describe('validateProject', () => {
  it('accepts a complete, non-overlapping three-interval project', () => {
    expect(validateProject(makeProject())).toEqual([]);
  });

  it('blocks an empty project at the material node first, and reports missing segments once material exists', () => {
    const withoutAsset = validateProject(makeProject({ asset: null, segments: [] }));
    expect(withoutAsset.map((error) => error.code)).toEqual(['asset-missing']);
    expect(withoutAsset[0].node).toBe('import');

    const withoutSegments = validateProject(makeProject({ segments: [] }));
    expect(withoutSegments.map((error) => error.code)).toEqual(['segments-empty']);
    expect(withoutSegments[0].node).toBe('mark');
  });

  it('locates negative, reversed, overlong and too-short intervals by segment id', () => {
    const project = makeProject({
      segments: [
        { id: 'bad-negative', name: '负值', start: -0.2, end: 1 },
        { id: 'bad-reversed', name: '反向', start: 2, end: 1.5 },
        { id: 'bad-beyond', name: '越界', start: 5.5, end: 7 },
        { id: 'bad-short', name: '太短', start: 3, end: 3.2 },
      ],
    });
    const errors = validateProject(project);
    expect(errors.some((error) => error.segmentId === 'bad-negative' && error.code === 'segment-start-negative')).toBe(true);
    expect(errors.some((error) => error.segmentId === 'bad-reversed' && error.code === 'segment-empty')).toBe(true);
    expect(errors.some((error) => error.segmentId === 'bad-beyond' && error.code === 'segment-end-beyond-media')).toBe(true);
    expect(errors.some((error) => error.segmentId === 'bad-short' && error.code === 'segment-too-short')).toBe(true);
    for (const error of errors) expect(error.message.length).toBeGreaterThan(4);
  });

  it('flags both members of an overlapping pair', () => {
    const project = makeProject({
      segments: [
        { id: 'a', name: 'A', start: 0.5, end: 2.2 },
        { id: 'b', name: 'B', start: 2.0, end: 3.0 },
        { id: 'c', name: 'C', start: 4.0, end: 5.0 },
      ],
    });
    const overlaps = validateProject(project).filter((error) => error.code === 'segments-overlap');
    expect(overlaps.map((error) => error.segmentId).sort()).toEqual(['a', 'b']);
    expect(overlaps.find((error) => error.segmentId === 'a')?.message).toContain('B');
  });

  it('allows touching boundaries but not an actual overlap', () => {
    const touching = makeProject({
      segments: [
        { id: 'a', name: 'A', start: 0.5, end: 2 },
        { id: 'b', name: 'B', start: 2, end: 3.5 },
      ],
    });
    expect(validateProject(touching).filter((error) => error.code === 'segments-overlap')).toHaveLength(0);
  });

  it('enforces the 20 interval default limit and the configurable minimum length', () => {
    const many = makeProject({
      segments: Array.from({ length: 21 }, (_, index) => ({
        id: `s-${index}`,
        name: `片段 ${index + 1}`,
        start: index * 0.25,
        end: index * 0.25 + 0.2,
      })),
      settings: { concurrency: 2, minSegmentDuration: 0.1 },
    });
    expect(validateProject(many).some((error) => error.code === 'segments-limit')).toBe(true);

    const tooShortForSetting = makeProject({ settings: { concurrency: 2, minSegmentDuration: 1.2 } });
    const errors = validateProject(tooShortForSetting);
    expect(errors.filter((error) => error.code === 'segment-too-short')).toHaveLength(3);
  });

  it('rejects audio extraction when the source has no audio track and reports it before any task exists', () => {
    const base = makeProject();
    const project = makeProject({
      asset: { ...base.asset!, metadata: { ...base.asset!.metadata, hasAudio: false, audioCodec: null } },
      nodes: { output: null, audio: { mode: 'with-video', format: 'mp3' } },
    });
    const errors = validateProject(project);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ node: 'audio', code: 'source-no-audio' });
  });

  it('validates settings and output enums instead of silently accepting unknown values', () => {
    const bad = makeProject({
      settings: { concurrency: 9, minSegmentDuration: 0 },
      nodes: {
        output: { resolution: '4k', bitrate: 'auto', container: 'mkv' } as never,
        audio: { mode: 'with-video', format: 'ogg' as never },
      },
    });
    const codes = validateProject(bad).map((error) => error.code);
    expect(codes).toEqual(expect.arrayContaining(['invalid-concurrency', 'invalid-min-duration', 'output-invalid', 'audio-invalid-format']));
  });
});

describe('computeConfigSignature', () => {
  it('changes for interval, name, node parameters, asset and min length; ignores concurrency and project name', () => {
    const base = makeProject();
    const initial = computeConfigSignature(base);
    expect(computeConfigSignature(makeProject({ name: '另一个名字', settings: { concurrency: 4, minSegmentDuration: 0.5 } }))).toBe(initial);

    const renamed = makeProject();
    renamed.segments[0].name = '改名了';
    expect(computeConfigSignature(renamed)).not.toBe(initial);

    const moved = makeProject();
    moved.segments[0].end = 1.6;
    expect(computeConfigSignature(moved)).not.toBe(initial);

    const output = makeProject({ nodes: { output: { resolution: '720p', bitrate: '4', container: 'mp4' }, audio: null } });
    expect(computeConfigSignature(output)).not.toBe(initial);

    const minDuration = makeProject({ settings: { concurrency: 2, minSegmentDuration: 0.7 } });
    expect(computeConfigSignature(minDuration)).not.toBe(initial);

    const differentAsset = makeProject();
    differentAsset.asset!.id = 'asset-2';
    expect(computeConfigSignature(differentAsset)).not.toBe(initial);
  });
});
