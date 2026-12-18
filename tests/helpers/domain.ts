import path from 'node:path';
import type { Project } from '../../server/models.js';
import type { Run, Task } from '../../server/models.js';
import { computeConfigSignature } from '../../server/validation.js';
import { planOutputs } from '../../server/plan.js';

export function makeProject(overrides: Partial<Project> = {}): Project {
  const dir = path.resolve('.tmp', 'domain-project');
  const project: Project = {
    id: 'p-unit',
    name: '单元测试项目',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastAccessedAt: Date.now(),
    revision: 1,
    dir,
    asset: {
      id: 'asset-1',
      originalName: '测试 素材.mp4',
      sourceType: 'upload',
      sourceUrl: null,
      size: 1_000_000,
      createdAt: '2026-01-01T00:00:00.000Z',
      previewKind: 'original',
      dir: path.join(dir, 'assets', 'asset-1'),
      sourcePath: path.join(dir, 'assets', 'asset-1', 'source.mp4'),
      previewPath: path.join(dir, 'assets', 'asset-1', 'source.mp4'),
      thumbnailPaths: [path.join(dir, 'thumb.jpg')],
      metadata: {
        duration: 6,
        width: 1280,
        height: 720,
        sourceWidth: 1280,
        sourceHeight: 720,
        rotation: 0,
        fps: 30,
        videoCodec: 'h264',
        audioCodec: 'aac',
        hasAudio: true,
        bitRate: 2_000_000,
        pixelFormat: 'yuv420p',
        container: 'MP4',
        formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
        majorBrand: 'isom',
      },
    },
    segments: [
      { id: 'seg-1', name: '片段 01', start: 0.5, end: 1.5 },
      { id: 'seg-2', name: '片段 02', start: 2, end: 3 },
      { id: 'seg-3', name: '片段 03', start: 3.5, end: 4.5 },
    ],
    segmentSeq: 3,
    nodes: { output: null, audio: null },
    settings: { concurrency: 2, minSegmentDuration: 0.5 },
    currentRun: null,
    runSeq: 0,
    ...overrides,
  };
  return project;
}

export function makeRun(project: Project, overrides: Partial<Run> = {}): Run {
  const output = project.nodes.output;
  const audio = project.nodes.audio;
  const outputs = planOutputs(output, audio);
  const tasks: Task[] = project.segments.map((segment, index) => ({
    id: `task-${index + 1}`,
    order: index + 1,
    segmentId: segment.id,
    segmentName: segment.name,
    start: segment.start,
    end: segment.end,
    duration: segment.end - segment.start,
    status: 'queued',
    stage: 'queued',
    stageLabel: '排队中',
    progress: null,
    attempts: 0,
    error: null,
    artifacts: [],
    outputs: outputs.map((item) => ({ ...item })),
  }));
  const run: Run = {
    id: 'run-1',
    number: 1,
    status: 'running',
    createdAt: '2026-01-01T00:00:01.000Z',
    startedAt: '2026-01-01T00:00:01.000Z',
    finishedAt: null,
    configSignature: computeConfigSignature(project),
    config: {
      sourcePath: project.asset?.sourcePath ?? '',
      sourceOriginalName: project.asset?.originalName ?? '素材.mp4',
      sourceHasAudio: project.asset?.metadata.hasAudio ?? true,
      sourceMetadata: project.asset?.metadata ?? {
        duration: 6,
        width: 1280,
        height: 720,
        sourceWidth: 1280,
        sourceHeight: 720,
        rotation: 0,
        fps: 30,
        videoCodec: 'h264',
        audioCodec: 'aac',
        hasAudio: true,
        bitRate: null,
        pixelFormat: 'yuv420p',
        container: 'MP4',
        formatName: 'mp4',
        majorBrand: 'isom',
      },
      output: output ? { ...output } : null,
      audio: audio ? { ...audio } : null,
      concurrency: project.settings.concurrency,
    },
    tasks,
    ...overrides,
  };
  project.currentRun = run;
  project.runSeq = Math.max(project.runSeq, 1);
  return run;
}
