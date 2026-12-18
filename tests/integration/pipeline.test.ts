import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { fixturePaths } from '../helpers/fixtures.js';
import { artifactByKind, classifyColor, probeFile, sampleColorAt, startTestServer, type TestServer } from '../helpers/api.js';
import { resolveBinaries } from '../../server/binaries.js';
import { probeJson } from '../../server/ffprobe.js';

const fixtures = fixturePaths();
const downloadDir = path.resolve('.tmp', 'test-runtime', 'downloads');
fs.mkdirSync(downloadDir, { recursive: true });

async function saveDownload(base: string, url: string, extension = 'bin'): Promise<string> {
  const response = await fetch(base + url);
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status} for ${url}`);
  const target = path.join(downloadDir, `${randomUUID()}.${extension}`);
  fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
  return target;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 10_000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function fakeSuccessArtifact(task: { id: string; order: number; outputs: Array<{ kind: 'video' | 'audio'; format: 'mp4' | 'webm' | 'mp3' | 'm4a' | 'wav' }> }, index = 0) {
  const item = task.outputs[index] ?? { kind: 'video', format: 'mp4' };
  return {
    id: randomUUID(),
    kind: item.kind,
    format: item.format,
    mimeType: item.kind === 'video' ? 'video/mp4' : 'audio/mpeg',
    filename: `fake_${task.order}_${item.kind}.${item.format}`,
    path: path.join(downloadDir, `fake-${task.order}-${item.kind}.${item.format}`),
    size: 1234,
    duration: 1,
    width: item.kind === 'video' ? 640 : null,
    height: item.kind === 'video' ? 360 : null,
    videoCodec: item.kind === 'video' ? 'h264' : null,
    audioCodec: item.kind === 'video' ? 'aac' : 'mp3',
  };
}

describe('real FFmpeg pipeline integration', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server.close();
  });

  it('uploads by content (not extension), exposes real metadata, thumbnails, range-seeking preview and a proxy path for non-MP4 containers', async () => {
    const { api } = server;
    const project = await api.createProject('导入与解析');
    const view = await api.upload(project.id, fixtures.main, '我的 素材 01.mp4');
    const asset = view.asset!;
    expect(asset.originalName).toBe('我的 素材 01.mp4');
    expect(asset.sourceType).toBe('upload');
    expect(asset.metadata).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'aac',
      hasAudio: true,
      rotation: 0,
      container: 'MP4',
    });
    expect(asset.metadata.duration).toBeGreaterThan(5.8);
    expect(asset.metadata.duration).toBeLessThan(6.3);
    expect(asset.thumbnailUrls).toHaveLength(12);
    expect(asset.previewKind).toBe('original');
    expect(view.overall).toMatchObject({ status: 'unconfigured', label: '待标记片段', canRun: false });

    for (const index of [0, 6, 11]) {
      const thumb = await fetch(api.base + asset.thumbnailUrls[index]);
      expect(thumb.status).toBe(200);
      expect(thumb.headers.get('content-type')).toContain('image/jpeg');
      expect((await thumb.arrayBuffer()).byteLength).toBeGreaterThan(500);
    }

    const range = await fetch(api.base + asset.previewUrl, { headers: { Range: 'bytes=0-99' } });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-range')).toMatch(/^bytes 0-99\/\d+$/);
    expect(range.headers.get('accept-ranges')).toBe('bytes');
    expect((await range.arrayBuffer()).byteLength).toBe(100);

    const fullHead = await fetch(api.base + asset.previewUrl, { method: 'HEAD' });
    expect(fullHead.status).toBe(200);
    expect(Number(fullHead.headers.get('content-length'))).toBeGreaterThan(1_000_000);

    // A text file renamed .mp4 must be rejected by ffprobe, leaving the old asset untouched.
    const fakePath = path.join(downloadDir, `not-a-video-${randomUUID()}.mp4`);
    fs.writeFileSync(fakePath, 'this is not a video file');
    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(fakePath)], { type: 'video/mp4' }), '伪装.mp4');
    const rejected = await api.errorJson(`/api/projects/${project.id}/asset`, { method: 'POST', body: form });
    expect(rejected.status).toBe(422);
    expect(rejected.body.error?.code).toBe('INVALID_MEDIA');
    expect(rejected.body.error?.message).toMatch(/视频轨道|媒体|视频/);
    const unchanged = await api.json(`/api/projects/${project.id}`);
    expect(unchanged.asset?.id).toBe(asset.id);

    // Remux to Matroska: still H.264/AAC, but the browser preview needs a generated MP4 proxy.
    const mkvPath = path.join(downloadDir, `color-${randomUUID()}.mkv`);
    const remux = spawnSync(
      resolveBinaries().ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-y', '-i', fixtures.color, '-c', 'copy', '-f', 'matroska', mkvPath],
      { encoding: 'utf8' },
    );
    expect(remux.status).toBe(0);
    const proxied = await api.upload(project.id, mkvPath, '代理 测试.mkv');
    expect(proxied.asset?.metadata.width).toBe(640);
    expect(proxied.asset?.metadata.container).toContain('Matroska');
    expect(proxied.asset?.previewKind).toBe('proxy');
    expect(proxied.asset?.thumbnailUrls.length).toBeGreaterThanOrEqual(8);
    const proxyRange = await fetch(api.base + proxied.asset!.previewUrl, { headers: { Range: 'bytes=0-63' } });
    expect(proxyRange.status).toBe(206);
    expect(proxyRange.headers.get('content-type')).toBe('video/mp4');
    expect((await proxyRange.arrayBuffer()).byteLength).toBe(64);
    expect((await fetch(api.base + asset.thumbnailUrls[0])).status).toBe(404);
  });

  it('runs three default-spec segments with real concurrency 2, observable FFmpeg progress, complete H.264/AAC artifacts and a correct ZIP', async () => {
    const { api } = server;
    const project = await api.createProject('默认规格批次');
    await api.upload(project.id, fixtures.long, '演示 素材.mp4');
    const segments: Array<[number, number, string]> = [
      [0.4, 4.2, '海边 开场'],
      [4.8, 8.6, '街角 行走'],
      [9.2, 13.0, '日落 收尾'],
    ];
    for (const [start, end, name] of segments) await api.addSegment(project.id, start, end, name);
    const started = await api.post(`/api/projects/${project.id}/runs`, {});
    expect(started.currentRun?.status).toBe('running');
    expect(started.currentRun?.tasks).toHaveLength(3);
    expect(started.currentRun?.tasks.every((task) => task.status === 'queued')).toBe(true);

    let sawTwoProcessing = false;
    let sawThirdQueuedAtSameTime = false;
    let maxProcessing = 0;
    const progressValues = new Set<number>();
    const stages = new Set<string>();
    let finished = null as Awaited<ReturnType<typeof api.json>> | null;

    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const snapshot = await api.json(`/api/projects/${project.id}`);
      const run = snapshot.currentRun!;
      const processing = run.tasks.filter((task) => task.status === 'processing');
      const queued = run.tasks.filter((task) => task.status === 'queued');
      maxProcessing = Math.max(maxProcessing, processing.length);
      if (processing.length === 2) {
        sawTwoProcessing = true;
        if (queued.some((task) => task.order === 3)) sawThirdQueuedAtSameTime = true;
      }
      for (const task of run.tasks) {
        if (task.progress !== null) progressValues.add(task.progress);
        if (task.status === 'processing') stages.add(task.stage);
      }
      // While five-ish seconds of encoding is active, all writes must be rejected by the store lock.
      if (processing.length > 0 && !sawThirdQueuedAtSameTime && queued.length === 0) {
        // no-op: still keep polling
      }
      if (run.status !== 'running') {
        finished = snapshot;
        break;
      }
      await sleep(35);
    }

    expect(finished).toBeTruthy();
    const view = finished!;
    expect(sawTwoProcessing).toBe(true);
    expect(sawThirdQueuedAtSameTime).toBe(true);
    expect(maxProcessing).toBe(2);
    expect(stages.has('video')).toBe(true);
    expect(progressValues.size).toBeGreaterThan(0);
    expect([...progressValues].some((value) => value > 0 && value < 100)).toBe(true);

    expect(view.currentRun).toMatchObject({ status: 'success', partial: false });
    expect(view.currentRun?.counts).toEqual({ total: 3, queued: 0, processing: 0, success: 3, failed: 0 });
    expect(view.overall).toMatchObject({ status: 'success', label: '全部完成' });
    expect(view.currentRun?.tasks.map((task) => task.attempts)).toEqual([1, 1, 1]);

    for (const [index, task] of view.currentRun!.tasks.entries()) {
      expect(task.status).toBe('success');
      expect(task.artifacts).toHaveLength(1);
      const artifact = task.artifacts[0];
      expect(artifact).toMatchObject({ kind: 'video', format: 'mp4', mimeType: 'video/mp4' });
      expect(artifact.filename).toBe(`演示 素材_0${index + 1}_${segments[index][2]}_video.mp4`);
      expect(artifact.width).toBe(1920);
      expect(artifact.height).toBe(1080);
      const file = await saveDownload(api.base, artifact.downloadUrl, 'mp4');
      const probe = probeFile(file);
      expect(probe.streams.some((stream) => stream.codec_type === 'video' && stream.codec_name === 'h264')).toBe(true);
      expect(probe.streams.some((stream) => stream.codec_type === 'audio' && stream.codec_name === 'aac')).toBe(true);
      expect(probe.streams.find((stream) => stream.codec_type === 'video')?.width).toBe(1920);
      expect(probe.streams.find((stream) => stream.codec_type === 'video')?.height).toBe(1080);
      expect(probe.streams.find((stream) => stream.codec_type === 'video')?.avg_frame_rate).toBe('30/1');
      expect(probe.format.format_name).toContain('mp4');
      const duration = Number(probe.format.duration);
      expect(Math.abs(duration - task.duration)).toBeLessThan(0.16);
    }

    expect(view.currentRun?.zipUrl).toBeTruthy();
    expect(view.currentRun?.zipName).toContain('全部完成');
    const zipResponse = await fetch(api.base + view.currentRun!.zipUrl!);
    expect(zipResponse.status).toBe(200);
    expect(zipResponse.headers.get('content-type')).toContain('application/zip');
    expect(zipResponse.headers.get('x-delivery-status')).toBe('complete');
    expect(zipResponse.headers.get('content-disposition')).toContain("filename*=UTF-8''");
    const zipEntries = unzipSync(new Uint8Array(await zipResponse.arrayBuffer()));
    const expectedNames = view.currentRun!.tasks.map((task) => task.artifacts[0].filename).sort();
    expect(Object.keys(zipEntries).sort()).toEqual(expectedNames);
    for (const bytes of Object.values(zipEntries)) expect(bytes.byteLength).toBeGreaterThan(1000);

    // Range request on a delivered artifact supports browser seeking.
    const range = await fetch(api.base + view.currentRun!.tasks[0].artifacts[0].fileUrl, { headers: { Range: 'bytes=100-199' } });
    expect(range.status).toBe(206);
    expect((await range.arrayBuffer()).byteLength).toBe(100);
  });

  it('honors 720p / 4 Mbps MP4 and really emits VP9/Opus WebM at 480p, replacing old artifacts on the next round', async () => {
    const { api } = server;
    const project = await api.createProject('输出规格');
    await api.upload(project.id, fixtures.main, '规格 素材.mp4');
    await api.addSegment(project.id, 0.4, 2.2, '测试一');
    await api.post(`/api/projects/${project.id}/nodes`, { type: 'output' });
    const configured = await api.patch(`/api/projects/${project.id}/nodes/output`, {
      resolution: '720p',
      bitrate: '4',
      container: 'mp4',
    });
    expect(configured.nodeViews.find((node) => node.key === 'output')?.summary).toContain('720p');
    await api.post(`/api/projects/${project.id}/runs`, {});
    let view = await api.waitForRun(project.id);
    expect(view.currentRun?.status).toBe('success');
    const firstArtifact = view.currentRun!.tasks[0].artifacts[0];
    expect(firstArtifact.filename).toBe('规格 素材_01_测试一_video.mp4');
    expect(firstArtifact).toMatchObject({ kind: 'video', format: 'mp4', width: 1280, height: 720 });
    const firstFile = await saveDownload(api.base, firstArtifact.downloadUrl, 'mp4');
    const firstProbe = probeFile(firstFile);
    expect(firstProbe.streams.find((stream) => stream.codec_type === 'video')).toMatchObject({ codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '30/1' });
    expect(firstProbe.streams.find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('aac');
    expect(firstProbe.format.format_name).toContain('mp4');

    const firstZipUrl = view.currentRun!.zipUrl!;
    const firstDownloadUrl = firstArtifact.downloadUrl;

    // A config edit immediately turns the finished round stale and removes the ZIP offer.
    const switched = await api.patch(`/api/projects/${project.id}/nodes/output`, {
      resolution: '480p',
      bitrate: '2',
      container: 'webm',
    });
    expect(switched.currentRun?.stale).toBe(true);
    expect(switched.currentRun?.zipUrl).toBeNull();
    expect(switched.overall).toMatchObject({ status: 'stale', label: '结果已过期' });
    expect(switched.nodeViews.find((node) => node.key === 'output')?.status).toBe('stale');
    const staleZip = await api.errorJson(`/api/projects/${project.id}/runs/${view.currentRun!.id}/zip`);
    expect(staleZip.status).toBe(409);
    // Stale artifacts remain available only through the explicitly labelled old-results path.
    expect((await fetch(api.base + firstDownloadUrl)).status).toBe(200);

    await api.patch(`/api/projects/${project.id}/segments/${view.currentRun!.tasks[0].segmentId}`, { end: 1.4 });
    await api.post(`/api/projects/${project.id}/runs`, {});
    view = await api.waitForRun(project.id);
    expect(view.currentRun?.status).toBe('success');
    expect(view.currentRun?.number).toBe(2);
    expect(view.currentRun?.stale).toBe(false);
    const secondArtifact = view.currentRun!.tasks[0].artifacts[0];
    expect(secondArtifact.filename).toBe('规格 素材_01_测试一_video.webm');
    expect(secondArtifact).toMatchObject({ kind: 'video', format: 'webm', width: 854, height: 480 });
    const secondFile = await saveDownload(api.base, secondArtifact.downloadUrl, 'webm');
    const secondProbe = probeFile(secondFile);
    expect(secondProbe.format.format_name).toContain('webm');
    expect(secondProbe.streams.find((stream) => stream.codec_type === 'video')).toMatchObject({ codec_name: 'vp9', width: 854, height: 480 });
    expect(secondProbe.streams.find((stream) => stream.codec_type === 'audio')).toMatchObject({ codec_name: 'opus' });
    expect(Math.abs(Number(secondProbe.format.duration) - 1.0)).toBeLessThan(0.16);
    expect(view.currentRun?.zipUrl).toBeTruthy();
    expect(view.currentRun?.tasks.flatMap((task) => task.artifacts)).toHaveLength(1);

    // The old round no longer participates in current delivery or resolves from the server.
    expect((await fetch(api.base + firstDownloadUrl)).status).toBe(404);
    expect((await fetch(api.base + firstZipUrl)).status).toBe(404);
  });

  it('preserves portrait ratio without upscaling, outputs silent video for silent sources, blocks audio-only tasks early and applies rotation', async () => {
    const { api } = server;

    // Portrait source, target larger than the short side: must stay 360x640.
    const portrait = await api.createProject('竖屏不放大');
    await api.upload(portrait.id, fixtures.vertical, '竖屏.mp4');
    await api.addSegment(portrait.id, 0.2, 1.6, '全身');
    await api.post(`/api/projects/${portrait.id}/nodes`, { type: 'output' });
    await api.patch(`/api/projects/${portrait.id}/nodes/output`, { resolution: '1080p', bitrate: 'auto', container: 'mp4' });
    await api.post(`/api/projects/${portrait.id}/runs`, {});
    let view = await api.waitForRun(portrait.id);
    expect(view.currentRun?.status).toBe('success');
    expect(view.currentRun!.tasks[0].artifacts[0]).toMatchObject({ width: 360, height: 640 });
    let file = await saveDownload(api.base, view.currentRun!.tasks[0].artifacts[0].downloadUrl, 'mp4');
    let probe = probeFile(file);
    expect(probe.streams.find((stream) => stream.codec_type === 'video')).toMatchObject({ codec_name: 'h264', width: 360, height: 640 });
    expect(probe.streams.find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('aac');

    // Rotated source (metadata only): display 360x640, output pixels must be rotated and metadata cleared.
    const rotated = await api.createProject('旋转素材');
    const rotatedView = await api.upload(rotated.id, fixtures.rotated, '旋转.mp4');
    expect(rotatedView.asset?.metadata).toMatchObject({ rotation: 90, width: 360, height: 640, sourceWidth: 640, sourceHeight: 360 });
    await api.addSegment(rotated.id, 0.2, 1.2, '旋转后');
    await api.post(`/api/projects/${rotated.id}/nodes`, { type: 'output' });
    await api.patch(`/api/projects/${rotated.id}/nodes/output`, { resolution: '480p', bitrate: 'auto', container: 'mp4' });
    await api.post(`/api/projects/${rotated.id}/runs`, {});
    view = await api.waitForRun(rotated.id);
    expect(view.currentRun?.status).toBe('success');
    expect(view.currentRun!.tasks[0].artifacts[0]).toMatchObject({ width: 360, height: 640 });
    file = await saveDownload(api.base, view.currentRun!.tasks[0].artifacts[0].downloadUrl, 'mp4');
    const rotatedProbe = await probeJson(resolveBinaries().ffprobePath, file);
    const rotatedVideo = rotatedProbe.streams?.find((stream) => stream.codec_type === 'video');
    expect(rotatedVideo?.width).toBe(360);
    expect(rotatedVideo?.height).toBe(640);
    const rotationSideData = rotatedVideo?.side_data_list?.find((item) => item.rotation !== undefined)?.rotation;
    expect(Number(rotationSideData ?? 0)).toBe(0);

    // Silent source: default video is valid without an audio stream.
    const silent = await api.createProject('无音轨');
    await api.upload(silent.id, fixtures.noaudio, '无声.mp4');
    await api.addSegment(silent.id, 0.2, 1.0, '无声片段');
    await api.post(`/api/projects/${silent.id}/runs`, {});
    view = await api.waitForRun(silent.id);
    expect(view.currentRun?.status).toBe('success');
    expect(view.currentRun!.tasks[0].artifacts).toHaveLength(1);
    file = await saveDownload(api.base, view.currentRun!.tasks[0].artifacts[0].downloadUrl, 'mp4');
    probe = probeFile(file);
    expect(probe.streams.filter((stream) => stream.codec_type === 'video')).toHaveLength(1);
    expect(probe.streams.find((stream) => stream.codec_type === 'video')?.codec_name).toBe('h264');
    expect(probe.streams.some((stream) => stream.codec_type === 'audio')).toBe(false);

    // Audio node on a silent source is rejected before any task is created.
    await api.post(`/api/projects/${silent.id}/nodes`, { type: 'audio' });
    const before = await api.json(`/api/projects/${silent.id}`);
    expect(before.overall).toMatchObject({ status: 'failed', canRun: false });
    expect(before.overall.runDisabledReason).toMatch(/没有音轨/);
    const rejected = await api.errorJson(`/api/projects/${silent.id}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(rejected.status).toBe(422);
    expect(rejected.body.error?.code).toBe('VALIDATION_FAILED');
    expect(rejected.body.error?.validation?.some((error) => error.node === 'audio' && error.code === 'source-no-audio')).toBe(true);
    const after = await api.json(`/api/projects/${silent.id}`);
    expect(after.currentRun?.id).toBe(before.currentRun?.id);
    expect(after.currentRun?.tasks).toHaveLength(1);
  });

  it('cuts at the exact requested source interval (color boundaries and A/V duration), not at keyframes', async () => {
    const { api } = server;
    const project = await api.createProject('精确裁切');
    await api.upload(project.id, fixtures.color, '色彩 样片.mp4');
    await api.addSegment(project.id, 1.4, 2.6, '跨红绿');
    await api.addSegment(project.id, 4.3, 5.5, '蓝段');
    await api.post(`/api/projects/${project.id}/runs`, {});
    const view = await api.waitForRun(project.id);
    expect(view.currentRun?.status).toBe('success');

    expect(classifyColor(sampleColorAt(await saveDownload(api.base, view.currentRun!.tasks[0].artifacts[0].downloadUrl, 'mp4'), 0.2))).toBe('red');
    expect(classifyColor(sampleColorAt(await saveDownload(api.base, view.currentRun!.tasks[0].artifacts[0].downloadUrl, 'mp4'), 0.8))).toBe('green');
    expect(classifyColor(sampleColorAt(await saveDownload(api.base, view.currentRun!.tasks[1].artifacts[0].downloadUrl, 'mp4'), 0.4))).toBe('blue');

    const firstFile = await saveDownload(api.base, view.currentRun!.tasks[0].artifacts[0].downloadUrl, 'mp4');
    const probe = probeFile(firstFile);
    expect(Math.abs(Number(probe.format.duration) - 1.2)).toBeLessThan(0.16);
    expect(view.currentRun!.tasks[0].artifacts[0].duration).toBeGreaterThan(1.1);
    expect(view.currentRun!.tasks[0].artifacts[0].duration).toBeLessThan(1.4);
  });

  it('delivers both video and audio per segment, then switches to audio-only (output node skipped), and emits MP3, M4A and WAV', async () => {
    const { api } = server;
    const project = await api.createProject('音频交付');
    await api.upload(project.id, fixtures.color, '色彩 样片.mp4');
    await api.addSegment(project.id, 0.4, 1.6, '红段');
    await api.addSegment(project.id, 2.4, 3.6, '绿段');
    await api.post(`/api/projects/${project.id}/nodes`, { type: 'output' });
    await api.post(`/api/projects/${project.id}/nodes`, { type: 'audio' });
    await api.patch(`/api/projects/${project.id}/nodes/audio`, { mode: 'with-video', format: 'mp3' });
    await api.post(`/api/projects/${project.id}/runs`, {});
    let view = await api.waitForRun(project.id);
    expect(view.currentRun?.status).toBe('success');
    expect(view.currentRun?.tasks.every((task) => task.artifacts.length === 2)).toBe(true);
    const mp4File = await saveDownload(api.base, artifactByKind(view, 1, 'video').downloadUrl, 'mp4');
    const mp4Probe = probeFile(mp4File);
    expect(mp4Probe.streams.find((stream) => stream.codec_type === 'video')).toMatchObject({ codec_name: 'h264', width: 640, height: 360 });
    expect(mp4Probe.streams.find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('aac');
    const mp3 = artifactByKind(view, 1, 'audio');
    expect(mp3).toMatchObject({ format: 'mp3', kind: 'audio' });
    expect(mp3.videoCodec).toBeNull();
    expect(mp3.filename).toBe('色彩 样片_01_红段_audio.mp3');
    const mp3File = await saveDownload(api.base, mp3.downloadUrl, 'mp3');
    const mp3Probe = probeFile(mp3File);
    expect(mp3Probe.streams.filter((stream) => stream.codec_type === 'audio')).toHaveLength(1);
    expect(mp3Probe.streams.find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('mp3');
    expect(mp3Probe.streams.some((stream) => stream.codec_type === 'video')).toBe(false);
    expect(Math.abs(Number(mp3Probe.format.duration) - 1.2)).toBeLessThan(0.25);
    let zip = unzipSync(new Uint8Array(await (await fetch(api.base + view.currentRun!.zipUrl!)).arrayBuffer()));
    expect(Object.keys(zip)).toHaveLength(4);
    const completedRunId = view.currentRun!.id;

    // Audio-only: video is not generated, output node stays in the graph as skipped.
    await api.patch(`/api/projects/${project.id}/nodes/audio`, { mode: 'only', format: 'm4a' });
    const stale = await api.json(`/api/projects/${project.id}`);
    expect(stale.currentRun?.stale).toBe(true);
    await api.post(`/api/projects/${project.id}/runs`, {});
    view = await api.waitForRun(project.id);
    expect(view.currentRun?.status).toBe('success');
    expect(view.currentRun?.number).toBe(2);
    expect(view.graph.nodes.map((node) => node.id)).toEqual(['import', 'parse', 'mark', 'output', 'audio', 'export']);
    expect(view.nodeViews.find((node) => node.key === 'output')).toMatchObject({ status: 'skipped', summary: '已跳过：本次只输出音频' });
    expect(view.currentRun?.tasks.every((task) => task.artifacts.length === 1 && task.artifacts[0].kind === 'audio' && task.artifacts[0].format === 'm4a')).toBe(true);
    const m4a = artifactByKind(view, 1, 'audio');
    expect(m4a.filename).toBe('色彩 样片_01_红段_audio.m4a');
    const m4aFile = await saveDownload(api.base, m4a.downloadUrl, 'm4a');
    const m4aProbe = probeFile(m4aFile);
    expect(m4aProbe.streams.filter((stream) => stream.codec_type === 'audio')).toHaveLength(1);
    expect(m4aProbe.streams.find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('aac');
    expect(m4aProbe.streams.some((stream) => stream.codec_type === 'video')).toBe(false);
    zip = unzipSync(new Uint8Array(await (await fetch(api.base + view.currentRun!.zipUrl!)).arrayBuffer()));
    expect(Object.keys(zip).sort()).toEqual(['色彩 样片_01_红段_audio.m4a', '色彩 样片_02_绿段_audio.m4a']);

    // WAV 16-bit PCM variant also works through the same audio-only node.
    await api.patch(`/api/projects/${project.id}/nodes/audio`, { format: 'wav' });
    await api.post(`/api/projects/${project.id}/runs`, {});
    view = await api.waitForRun(project.id);
    expect(view.currentRun?.status).toBe('success');
    const wav = artifactByKind(view, 2, 'audio');
    expect(wav.filename).toBe('色彩 样片_02_绿段_audio.wav');
    const wavFile = await saveDownload(api.base, wav.downloadUrl, 'wav');
    const wavProbe = probeFile(wavFile);
    expect(wavProbe.streams.find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('pcm_s16le');
    expect(wavProbe.format.format_name).toContain('wav');

    // Previous rounds are gone from current delivery endpoints.
    expect(view.currentRun?.id).not.toBe(completedRunId);
    expect((await fetch(api.base + `/api/projects/${project.id}/runs/${completedRunId}/zip`)).status).toBe(404);
  });

  it('rejects invalid runs before creating any task, validates overlapping intervals by segment, and runs after correction', async () => {
    const { api } = server;
    const project = await api.createProject('校验拒绝');
    await api.upload(project.id, fixtures.color, '校验.mp4');

    const noSegments = await api.errorJson(`/api/projects/${project.id}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(noSegments.status).toBe(422);
    expect(noSegments.body.error?.validation?.map((error) => error.code)).toContain('segments-empty');
    expect((await api.json(`/api/projects/${project.id}`)).currentRun).toBeNull();

    const first = await api.addSegment(project.id, 0.4, 2.0, 'A');
    const second = await api.addSegment(project.id, 1.5, 3.0, 'B');
    const overlap = await api.errorJson(`/api/projects/${project.id}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(overlap.status).toBe(422);
    const overlapErrors = overlap.body.error?.validation ?? [];
    expect(overlapErrors.filter((error) => error.code === 'segments-overlap').map((error) => error.segmentId).sort()).toEqual([first.segmentId, second.segmentId].sort());
    expect((await api.json(`/api/projects/${project.id}`)).currentRun).toBeNull();

    // Fix the overlap and make one interval too short for the configured minimum: still no tasks.
    const fixed = await api.patch(`/api/projects/${project.id}/segments/${second.segmentId}`, { start: 2.4, end: 2.8 });
    expect(fixed.validationErrors.some((error) => error.code === 'segment-too-short' && error.segmentId === second.segmentId)).toBe(true);
    const tooShort = await api.errorJson(`/api/projects/${project.id}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(tooShort.status).toBe(422);
    expect(tooShort.body.error?.validation?.some((error) => error.segmentId === second.segmentId && error.code === 'segment-too-short')).toBe(true);
    expect((await api.json(`/api/projects/${project.id}`)).currentRun).toBeNull();

    await api.patch(`/api/projects/${project.id}/segments/${second.segmentId}`, { end: 3.2 });
    await api.post(`/api/projects/${project.id}/runs`, {});
    const view = await api.waitForRun(project.id);
    expect(view.currentRun?.status).toBe('success');
    expect(view.currentRun?.tasks).toHaveLength(2);
  });
});

describe('controlled executor: deterministic scheduling, lock, failure isolation and retry', () => {
  it('keeps at most two real tasks active, queues the third in timeline order, and rejects every edit while locked', async () => {
    const release = new Map<number, () => void>();
    const callOrders: number[] = [];
    let active = 0;
    let maxActive = 0;
    const executor = async (ctx: Parameters<Awaited<ReturnType<typeof startTestServer>>['built']['store']['executor']>[0]) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      callOrders.push(ctx.task.order);
      ctx.report({ stage: 'video', stageLabel: '编码视频 · 测试替身', progress: 10 });
      await new Promise<void>((resolve) => {
        release.set(ctx.task.order, resolve);
      });
      active -= 1;
      return [fakeSuccessArtifact(ctx.task, 0)];
    };
    const controlled = await startTestServer({ executor });
    try {
      const { api } = controlled;
      const project = await api.createProject('并发控制');
      await api.upload(project.id, fixtures.color, '并发.mp4');
      const a = await api.addSegment(project.id, 0.4, 1.4, 'A');
      await api.addSegment(project.id, 2.4, 3.4, 'B');
      await api.addSegment(project.id, 4.4, 5.4, 'C');
      expect(project.settings.concurrency).toBe(2);
      await api.post(`/api/projects/${project.id}/runs`, {});
      await waitUntil(() => release.has(1) && release.has(2), 5000, 'first two executor launches');

      let snapshot = await api.json(`/api/projects/${project.id}`);
      expect(snapshot.currentRun?.tasks.map((task) => task.status)).toEqual(['processing', 'processing', 'queued']);
      expect(snapshot.currentRun?.tasks[2].attempts).toBe(0);
      expect(callOrders).toEqual([1, 2]);
      expect(maxActive).toBe(2);
      expect(snapshot.overall.label).toBe('运行中 0/3');

      // All configuration mutations must be refused without changing a single value.
      const beforeJson = JSON.stringify({ segments: snapshot.segments, nodes: snapshot.nodes, settings: snapshot.settings });
      const lockedSegment = await api.errorJson(`/api/projects/${project.id}/segments/${a.segmentId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '不应生效' }),
      });
      expect(lockedSegment.status).toBe(409);
      expect(lockedSegment.body.error?.code).toBe('RUN_LOCKED');
      const lockedNode = await api.errorJson(`/api/projects/${project.id}/nodes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'output' }),
      });
      expect(lockedNode.status).toBe(409);
      const lockedSettings = await api.errorJson(`/api/projects/${project.id}/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ concurrency: 1 }),
      });
      expect(lockedSettings.status).toBe(409);
      const lockedDelete = await api.errorJson(`/api/projects/${project.id}/asset`, { method: 'DELETE' });
      expect(lockedDelete.status).toBe(409);
      const afterLock = await api.json(`/api/projects/${project.id}`);
      expect(JSON.stringify({ segments: afterLock.segments, nodes: afterLock.nodes, settings: afterLock.settings })).toBe(beforeJson);

      // Releasing the first task must immediately launch the third, preserving timeline order.
      release.get(1)!();
      await waitUntil(() => release.has(3), 5000, 'third executor launch');
      snapshot = await api.json(`/api/projects/${project.id}`);
      expect(snapshot.currentRun?.tasks.map((task) => task.status)).toEqual(['success', 'processing', 'processing']);
      expect(callOrders).toEqual([1, 2, 3]);
      expect(maxActive).toBe(2);

      release.get(2)!();
      release.get(3)!();
      snapshot = await api.waitForRun(project.id);
      expect(snapshot.currentRun).toMatchObject({ status: 'success', counts: { total: 3, success: 3, failed: 0 } });
      expect(snapshot.currentRun?.tasks.map((task) => task.attempts)).toEqual([1, 1, 1]);
      expect(maxActive).toBe(2);
    } finally {
      await controlled.close();
    }
  });

  it('fails only the chosen segment, keeps other results, retries only that task and preserves successful artifact ids', async () => {
    const calls: Array<{ order: number; attempt: number }> = [];
    const executor = async (ctx: Parameters<Awaited<ReturnType<typeof startTestServer>>['built']['store']['executor']>[0]) => {
      calls.push({ order: ctx.task.order, attempt: ctx.task.attempts });
      if (ctx.task.order === 2 && ctx.task.attempts === 1) {
        ctx.report({ stage: 'video', stageLabel: '编码视频 · 测试替身', progress: 22 });
        throw new Error('测试替身：模拟编码器临时故障');
      }
      await sleep(25);
      ctx.report({ stage: 'verify', stageLabel: '校验产物', progress: 97 });
      return [fakeSuccessArtifact(ctx.task, 0)];
    };
    const controlled = await startTestServer({ executor });
    try {
      const { api } = controlled;
      const project = await api.createProject('失败隔离与重试');
      await api.upload(project.id, fixtures.color, '重试.mp4');
      await api.addSegment(project.id, 0.4, 1.4, 'A');
      await api.addSegment(project.id, 2.4, 3.4, 'B');
      await api.addSegment(project.id, 4.4, 5.4, 'C');
      await api.post(`/api/projects/${project.id}/runs`, {});
      let view = await api.waitForRun(project.id);

      expect(view.currentRun).toMatchObject({ status: 'partial_failure', partial: true });
      expect(view.currentRun?.counts).toEqual({ total: 3, queued: 0, processing: 0, success: 2, failed: 1 });
      expect(view.overall).toMatchObject({ status: 'partial_failure', label: '部分失败' });
      expect(view.currentRun?.tasks.map((task) => task.status)).toEqual(['success', 'failed', 'success']);
      expect(view.currentRun?.tasks[1].error).toMatchObject({ stage: 'video', stageLabel: '编码视频 · 测试替身', message: expect.stringContaining('模拟编码器临时故障') });
      expect(view.currentRun?.tasks[1].artifacts).toEqual([]);
      expect(view.currentRun?.tasks[0].artifacts).toHaveLength(1);
      expect(view.currentRun?.tasks[2].artifacts).toHaveLength(1);
      expect(view.currentRun?.zipUrl).toBeTruthy();
      expect(view.currentRun?.zipName).toContain('部分完成');
      expect(view.nodeViews.find((node) => node.key === 'export')?.status).toBe('partial_failure');

      const successfulBefore = [view.currentRun!.tasks[0].artifacts[0].id, view.currentRun!.tasks[2].artifacts[0].id];
      const failedTaskId = view.currentRun!.tasks[1].id;
      const runId = view.currentRun!.id;

      // Retrying a successful task is refused; retrying the failure succeeds without touching the others.
      const notFailed = await api.errorJson(`/api/projects/${project.id}/runs/${runId}/tasks/${view.currentRun!.tasks[0].id}/retry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(notFailed.status).toBe(409);
      expect(notFailed.body.error?.code).toBe('TASK_NOT_FAILED');

      const retried = await api.post(`/api/projects/${project.id}/runs/${runId}/tasks/${failedTaskId}/retry`, {});
      expect(retried.currentRun?.status).toBe('running');
      expect(retried.currentRun?.tasks.map((task) => task.status)).toEqual(['success', 'queued', 'success']);
      view = await api.waitForRun(project.id);
      expect(view.currentRun?.status).toBe('success');
      expect(view.currentRun?.tasks.map((task) => task.status)).toEqual(['success', 'success', 'success']);
      expect(view.currentRun?.tasks.map((task) => task.attempts)).toEqual([1, 2, 1]);
      expect(calls).toEqual([
        { order: 1, attempt: 1 },
        { order: 2, attempt: 1 },
        { order: 3, attempt: 1 },
        { order: 2, attempt: 2 },
      ]);
      expect(view.currentRun?.tasks[0].artifacts[0].id).toBe(successfulBefore[0]);
      expect(view.currentRun?.tasks[2].artifacts[0].id).toBe(successfulBefore[1]);
      expect(view.currentRun?.tasks[1].artifacts).toHaveLength(1);
      expect(view.currentRun?.tasks[1].error).toBeNull();
      expect(view.currentRun?.zipUrl).toBeTruthy();
      expect(view.currentRun?.zipName).toContain('全部完成');
      expect(view.currentRun?.tasks[1].error).toBeNull();
    } finally {
      await controlled.close();
    }
  });
});
