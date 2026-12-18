import { describe, expect, it } from 'vitest';
import { makeProject, makeRun } from '../helpers/domain.js';
import { buildGraphView, serializeProject } from '../../server/views.js';
import type { Capabilities } from '../../shared/types.js';
import type { StoredArtifact } from '../../server/models.js';

const capabilities: Capabilities = {
  ffmpeg: true,
  ffprobe: true,
  directLinks: true,
  platformPages: false,
  maxUploadMb: 1024,
  maxUrlDownloadMb: 300,
  linkTimeoutSec: 120,
  platformNote: 'test',
};

function fakeArtifact(kind: 'video' | 'audio', index: number): StoredArtifact {
  const video = kind === 'video';
  return {
    id: `artifact-${kind}-${index}`,
    kind,
    format: video ? 'mp4' : 'mp3',
    mimeType: video ? 'video/mp4' : 'audio/mpeg',
    filename: `测试_0${index}_片段_${kind}.${video ? 'mp4' : 'mp3'}`,
    path: `.tmp/fake-${kind}-${index}`,
    size: video ? 100_000 : 20_000,
    duration: 1,
    width: video ? 1280 : null,
    height: video ? 720 : null,
    videoCodec: video ? 'h264' : null,
    audioCodec: video ? 'aac' : 'mp3',
  };
}

describe('unified server-side node state machine', () => {
  it('shows ready/unconfigured nodes before any run (no fake success)', () => {
    const project = makeProject({ nodes: { output: null, audio: null } });
    const view = serializeProject(project, capabilities);
    const byKey = Object.fromEntries(view.nodeViews.map((node) => [node.key, node]));
    expect(byKey.import.status).toBe('success');
    expect(byKey.parse.status).toBe('success');
    expect(byKey.mark.status).toBe('ready');
    expect(byKey.export.status).toBe('ready');
    expect(byKey.output).toBeUndefined();
    expect(byKey.audio).toBeUndefined();
    expect(view.currentRun).toBeNull();
    expect(view.overall).toMatchObject({ status: 'ready', canRun: true });

    const empty = serializeProject(makeProject({ asset: null, segments: [] }), capabilities);
    expect(empty.overall).toMatchObject({ status: 'unconfigured', canRun: false });
    expect(empty.segments).toEqual([]);
    expect(empty.overall.runDisabledReason).toMatch(/导入/);
  });

  it('queues every node before launch, activates only the real current stage edge, and keeps downstream nodes honest', () => {
    const project = makeProject({
      nodes: {
        output: { resolution: '720p', bitrate: '4', container: 'mp4' },
        audio: { mode: 'with-video', format: 'mp3' },
      },
    });
    const run = makeRun(project);
    let view = serializeProject(project, capabilities);

    expect(view.overall.label).toBe('运行中 0/3');
    expect(view.graph.edges.every((edge) => !edge.active)).toBe(true);
    expect(view.nodeViews.find((node) => node.key === 'output')?.status).toBe('queued');
    expect(view.nodeViews.find((node) => node.key === 'audio')).toMatchObject({ status: 'queued', summary: '排队 3 项' });
    expect(view.currentRun?.zipUrl).toBeNull();

    run.tasks[0].status = 'processing';
    run.tasks[0].stage = 'video';
    run.tasks[0].stageLabel = '编码视频 · H.264 / AAC';
    run.tasks[0].progress = 24;
    run.tasks[1].status = 'processing';
    run.tasks[1].stage = 'prepare';
    view = serializeProject(project, capabilities);

    expect(view.nodeViews.find((node) => node.key === 'output')).toMatchObject({ status: 'running', summary: '运行中 0/3', progress: 8 });
    expect(view.nodeViews.find((node) => node.key === 'audio')).toMatchObject({
      status: 'queued',
      summary: '等待音频阶段',
      progress: null,
    });
    expect(view.nodeViews.find((node) => node.key === 'export')).toMatchObject({
      status: 'queued',
      summary: '等待产物校验',
      progress: null,
    });
    expect(view.graph.edges.filter((edge) => edge.active).map((edge) => edge.id)).toEqual(['mark->output']);

    // Once a task reaches audio, that edge lights up and the output node no longer claims active percent progress.
    run.tasks[0].stage = 'audio';
    run.tasks[0].stageLabel = '提取音频';
    run.tasks[0].progress = 72;
    view = serializeProject(project, capabilities);
    expect(view.graph.edges.filter((edge) => edge.active).map((edge) => edge.id)).toEqual(['output->audio']);
    expect(view.nodeViews.find((node) => node.key === 'audio')).toMatchObject({ status: 'running', progress: 24 });
    expect(view.nodeViews.find((node) => node.key === 'output')).toMatchObject({ status: 'running', progress: null });
    expect(view.nodeViews.find((node) => node.key === 'export')?.status).toBe('queued');

    run.tasks[0].stage = 'verify';
    run.tasks[0].progress = 97;
    view = serializeProject(project, capabilities);
    expect(view.graph.edges.filter((edge) => edge.active).map((edge) => edge.id)).toEqual(['audio->export']);

    // While some task is still running, artifact counts are real and no ZIP is offered yet.
    run.tasks[0].status = 'success';
    run.tasks[0].stage = 'done';
    run.tasks[0].stageLabel = '完成';
    run.tasks[0].progress = 100;
    run.tasks[0].artifacts = [fakeArtifact('video', 1), fakeArtifact('audio', 1)];
    view = serializeProject(project, capabilities);
    expect(view.overall).toMatchObject({ status: 'running', label: '运行中 1/3' });
    expect(view.nodeViews.find((node) => node.key === 'export')).toMatchObject({
      status: 'running',
      summary: '运行中 1/3 · 已校验 2 个',
    });
    expect(view.currentRun?.zipUrl).toBeNull();
    expect(view.graph.edges.filter((edge) => edge.active)).toEqual([]);
  });

  it('finishes as success, partial failure or total failure from real task states, and exposes ZIP only when at least one artifact succeeded', () => {
    const project = makeProject({
      nodes: { output: null, audio: { mode: 'with-video', format: 'mp3' } },
    });
    const run = makeRun(project);

    run.tasks.forEach((task) => {
      task.status = 'success';
      task.stage = 'done';
      task.progress = 100;
      task.artifacts = [fakeArtifact('video', task.order), fakeArtifact('audio', task.order)];
    });
    run.status = 'success';
    run.finishedAt = '2026-01-01T00:01:00.000Z';
    let view = serializeProject(project, capabilities);
    expect(view.overall).toMatchObject({ status: 'success', label: '全部完成', canRun: true });
    expect(view.currentRun).toMatchObject({ partial: false, zipUrl: expect.stringContaining('/zip') });
    expect(view.currentRun?.tasks.flatMap((task) => task.artifacts)).toHaveLength(6);
    expect(view.nodeViews.find((node) => node.key === 'mark')?.summary).toContain('本轮已使用');

    // One failure must isolate to that segment and keep successful artifacts deliverable.
    run.tasks[1].status = 'failed';
    run.tasks[1].stage = 'failed';
    run.tasks[1].artifacts = [];
    run.tasks[1].error = { stage: 'video', stageLabel: '编码视频', message: '编码器临时故障' };
    run.status = 'partial_failure';
    view = serializeProject(project, capabilities);
    expect(view.overall).toMatchObject({ status: 'partial_failure', label: '部分失败' });
    expect(view.currentRun?.zipUrl).toBeTruthy();
    expect(view.currentRun?.partial).toBe(true);
    expect(view.currentRun?.zipName).toContain('部分完成');
    expect(view.nodeViews.find((node) => node.key === 'export')).toMatchObject({
      status: 'partial_failure',
      summary: '部分完成 · 2 成功 / 1 失败',
    });
    expect(view.currentRun?.tasks[0].artifacts).toHaveLength(2);
    expect(view.currentRun?.tasks[1].artifacts).toHaveLength(0);

    for (const task of run.tasks) {
      task.status = 'failed';
      task.artifacts = [];
    }
    run.status = 'failed';
    view = serializeProject(project, capabilities);
    expect(view.overall).toMatchObject({ status: 'failed', label: '全部失败' });
    expect(view.currentRun?.zipUrl).toBeNull();
    expect(view.currentRun?.partial).toBe(true);
  });

  it('marks audio-only output node as skipped while still preserving it in the graph', () => {
    const project = makeProject({
      nodes: {
        output: { resolution: '720p', bitrate: '4', container: 'webm' },
        audio: { mode: 'only', format: 'm4a' },
      },
    });
    const run = makeRun(project);
    run.tasks.forEach((task) => {
      task.status = 'success';
      task.stage = 'done';
      task.progress = 100;
      task.artifacts = [{ ...fakeArtifact('audio', task.order), format: 'm4a', mimeType: 'audio/mp4', audioCodec: 'aac', filename: `测试_0${task.order}_audio.m4a` }];
    });
    run.status = 'success';
    const view = serializeProject(project, capabilities);
    expect(view.nodeViews.find((node) => node.key === 'output')).toMatchObject({
      status: 'skipped',
      summary: '已跳过：本次只输出音频',
    });
    expect(view.nodeViews.find((node) => node.key === 'audio')?.status).toBe('success');
    expect(view.graph.nodes.map((node) => node.id)).toEqual(['import', 'parse', 'mark', 'output', 'audio', 'export']);
    const skippedEdges = view.graph.edges.filter((edge) => edge.skipped).map((edge) => edge.id);
    expect(skippedEdges).toEqual(['mark->output', 'output->audio']);
    expect(view.graph.edges).toHaveLength(5);
    for (const task of view.currentRun!.tasks) expect(task.artifacts.map((artifact) => artifact.kind)).toEqual(['audio']);
    expect(view.currentRun?.zipUrl).toBeTruthy();
  });

  it('turns all affected results stale immediately after a config edit and removes the ZIP offer', () => {
    const project = makeProject({ nodes: { output: { resolution: '720p', bitrate: '4', container: 'mp4' }, audio: { mode: 'with-video', format: 'mp3' } } });
    const run = makeRun(project);
    run.tasks.forEach((task) => {
      task.status = 'success';
      task.stage = 'done';
      task.progress = 100;
      task.artifacts = [fakeArtifact('video', task.order), fakeArtifact('audio', task.order)];
    });
    run.status = 'success';
    let view = serializeProject(project, capabilities);
    expect(view.currentRun?.stale).toBe(false);

    project.nodes.output!.bitrate = '2';
    view = serializeProject(project, capabilities);
    expect(view.currentRun?.stale).toBe(true);
    expect(view.currentRun?.zipUrl).toBeNull();
    expect(view.overall).toMatchObject({ status: 'stale', label: '结果已过期', canRun: true, stale: true });
    expect(view.nodeViews.find((node) => node.key === 'output')?.status).toBe('stale');
    expect(view.nodeViews.find((node) => node.key === 'audio')?.status).toBe('stale');
    expect(view.nodeViews.find((node) => node.key === 'export')?.status).toBe('stale');
    expect(view.nodeViews.find((node) => node.key === 'mark')?.status).toBe('ready');

    // Reverting to the exact signature makes the old result describe the current config again.
    project.nodes.output!.bitrate = '4';
    expect(serializeProject(project, capabilities).currentRun?.stale).toBe(false);
  });

  it('rejects invalid edits without calling a run deliverable: invalid config blocks run and reports a specific reason', () => {
    const project = makeProject({
      nodes: { output: null, audio: { mode: 'with-video', format: 'mp3' } },
      segments: [
        { id: 'seg-1', name: '片段 01', start: 0.5, end: 2 },
        { id: 'seg-2', name: '片段 02', start: 1.8, end: 3 },
        { id: 'seg-3', name: '片段 03', start: 3.5, end: 4.5 },
      ],
    });
    const view = serializeProject(project, capabilities);
    expect(view.overall).toMatchObject({ status: 'failed', label: '配置待修正', canRun: false });
    expect(view.overall.runDisabledReason).toMatch(/重叠/);
    expect(view.nodeViews.find((node) => node.key === 'mark')?.status).toBe('failed');
  });
});

describe('fixed graph topology', () => {
  it('auto-connects optional nodes in the only legal order and reconnects whatever remains', () => {
    const none = makeProject();
    expect(buildGraphView(none, null, false).edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      'import->parse',
      'parse->mark',
      'mark->export',
    ]);

    const outputOnly = makeProject({ nodes: { output: { resolution: 'source', bitrate: 'auto', container: 'mp4' }, audio: null } });
    expect(buildGraphView(outputOnly, null, false).edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      'import->parse',
      'parse->mark',
      'mark->output',
      'output->export',
    ]);

    const both = makeProject({
      nodes: {
        output: { resolution: 'source', bitrate: 'auto', container: 'mp4' },
        audio: { mode: 'with-video', format: 'mp3' },
      },
    });
    expect(buildGraphView(both, null, false).edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      'import->parse',
      'parse->mark',
      'mark->output',
      'output->audio',
      'audio->export',
    ]);

    both.nodes.output = null;
    both.nodes.audio = { mode: 'with-video', format: 'mp3' };
    expect(buildGraphView(both, null, false).edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      'import->parse',
      'parse->mark',
      'mark->audio',
      'audio->export',
    ]);
  });
});
