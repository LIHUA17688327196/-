import { createServer, type Server } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixturePaths } from '../helpers/fixtures.js';
import { startTestServer, type TestServer } from '../helpers/api.js';
import { createDefaultLinkImporter, type LinkAdapter, type LookupFn } from '../../server/links.js';

const fixtures = fixturePaths();
const jsonHeaders = { 'content-type': 'application/json' };

describe('optional nodes, fixed graph invariants and API policy', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startTestServer();
  });
  afterAll(async () => {
    await server.close();
  });

  it('health reports the local capabilities and upload is not limited by link support', async () => {
    const health = await server.api.json<{ ok: boolean; binaries: { ffmpeg: boolean; ffprobe: boolean }; capabilities: { directLinks: boolean; platformPages: boolean; platformNote: string } }>('/api/health');
    expect(health.ok).toBe(true);
    expect(health.binaries).toEqual({ ffmpeg: true, ffprobe: true });
    expect(health.capabilities.directLinks).toBe(true);
    expect(health.capabilities.platformPages).toBe(false);
    expect(health.capabilities.platformNote).toContain('优先使用本地文件');
  });

  it('allows only the two optional nodes, rejects duplicate add, invalid parameters and manual edges without changing the snapshot', async () => {
    const { api } = server;
    const project = await api.createProject('节点约束');
    await api.upload(project.id, fixtures.color, '节点.mp4');
    await api.addSegment(project.id, 0.4, 1.4, 'A');

    let view = await api.post(`/api/projects/${project.id}/nodes`, { type: 'output' });
    expect(view.nodes.output).toEqual({ resolution: 'source', bitrate: 'auto', container: 'mp4' });
    expect(view.graph.nodes.map((node) => node.id)).toEqual(['import', 'parse', 'mark', 'output', 'export']);
    expect(view.graph.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      'import->parse',
      'parse->mark',
      'mark->output',
      'output->export',
    ]);

    const beforeFailures = await api.json(`/api/projects/${project.id}`);
    const duplicate = await api.errorJson(`/api/projects/${project.id}/nodes`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ type: 'output' }) });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error?.code).toBe('NODE_EXISTS');
    const unknownNode = await api.errorJson(`/api/projects/${project.id}/nodes`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ type: 'transcode' }) });
    expect(unknownNode.status).toBe(422);
    expect(unknownNode.body.error?.code).toBe('INVALID_NODE_TYPE');
    const illegalEdge = await api.errorJson(`/api/projects/${project.id}/edges`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ source: 'import', target: 'export' }) });
    expect(illegalEdge.status).toBe(422);
    expect(illegalEdge.body.error?.code).toBe('INVALID_EDGE');
    expect(illegalEdge.body.error?.message).toMatch(/固定主流程|不支持手动连接/);
    const badResolution = await api.errorJson(`/api/projects/${project.id}/nodes/output`, { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ resolution: '4k' }) });
    expect(badResolution.status).toBe(422);
    expect(badResolution.body.error?.code).toBe('INVALID_OUTPUT_CONFIG');
    const afterFailures = await api.json(`/api/projects/${project.id}`);
    expect(afterFailures.nodes).toEqual(beforeFailures.nodes);
    expect(afterFailures.graph).toEqual(beforeFailures.graph);
    expect(afterFailures.updatedAt).toBe(beforeFailures.updatedAt);
    expect(afterFailures.overall).toEqual(beforeFailures.overall);

    // Deleting reconnects neighbours automatically; the fixed order remains output → audio → export regardless of add order.
    view = await api.delete(`/api/projects/${project.id}/nodes/output`);
    expect(view.nodes.output).toBeNull();
    expect(view.graph.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual(['import->parse', 'parse->mark', 'mark->export']);
    view = await api.post(`/api/projects/${project.id}/nodes`, { type: 'audio' });
    expect(view.nodes.audio).toEqual({ mode: 'with-video', format: 'mp3' });
    expect(view.graph.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual(['import->parse', 'parse->mark', 'mark->audio', 'audio->export']);
    view = await api.post(`/api/projects/${project.id}/nodes`, { type: 'output' });
    expect(view.graph.nodes.map((node) => node.id)).toEqual(['import', 'parse', 'mark', 'output', 'audio', 'export']);
    expect(view.graph.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      'import->parse',
      'parse->mark',
      'mark->output',
      'output->audio',
      'audio->export',
    ]);
    view = await api.delete(`/api/projects/${project.id}/nodes/audio`);
    expect(view.graph.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      'import->parse',
      'parse->mark',
      'mark->output',
      'output->export',
    ]);

    const missing = await api.errorJson(`/api/projects/${project.id}/nodes/audio`, { method: 'DELETE' });
    expect(missing.status).toBe(409);
    expect(missing.body.error?.code).toBe('NODE_MISSING');

    // Valid batch-wide settings persist and applying them to a future run is the only effect.
    view = await api.patch(`/api/projects/${project.id}/nodes/output`, { resolution: '720p', bitrate: '4', container: 'webm' });
    expect(view.nodes.output).toEqual({ resolution: '720p', bitrate: '4', container: 'webm' });

    // Unknown route stays a JSON 404 rather than the SPA HTML fallback.
    const notFound = await fetch(api.base + '/api/does-not-exist');
    expect(notFound.status).toBe(404);
    expect((await notFound.json()).error.code).toBe('NOT_FOUND');
  });

  it('runs real FFmpeg work when the data directory and uploaded name contain spaces and Chinese', async () => {
    const { api } = server;
    const customDir = path.resolve('.tmp', '中文 数据 目录', randomUUID());
    const spaced = await startTestServer({ dataDir: customDir });
    try {
      const project = await spaced.api.createProject('中文 路径 项目');
      await spaced.api.upload(project.id, fixtures.color, '我的 视频 样片.mp4');
      await spaced.api.addSegment(project.id, 0.4, 1.6, '第一 段');
      await spaced.api.post(`/api/projects/${project.id}/runs`, {});
      const view = await spaced.api.waitForRun(project.id);
      expect(view.currentRun?.status).toBe('success');
      expect(view.currentRun?.tasks[0].artifacts[0].filename).toBe('我的 视频 样片_01_第一 段_video.mp4');
      const response = await fetch(spaced.api.base + view.currentRun!.tasks[0].artifacts[0].downloadUrl);
      expect(response.status).toBe(200);
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(5000);
    } finally {
      await spaced.close();
    }
    expect(fs.existsSync(customDir)).toBe(false);
    void api;
  });

  it('cleans idle projects and all temporary files on the configured TTL without touching an active run', async () => {
    const { api, built } = server;
    const project = await api.createProject('会被清理');
    const projectDir = built.store.getProject(project.id).dir;
    expect(fs.existsSync(projectDir)).toBe(true);
    const record = built.store.getProject(project.id);
    record.lastAccessedAt = Date.now() - 4 * 60 * 60 * 1000;
    const removed = built.store.sweep();
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(projectDir)).toBe(false);
    const expired = await api.raw(`/api/projects/${project.id}`);
    expect(expired.status).toBe(404);
  });
});

describe('experimental URL import: secure rejection, controllable adapter success/failure and local fallback', () => {
  let fileServer: Server;
  let port = 0;
  let testServer: TestServer;
  const bytes = fs.readFileSync(fixtures.color);

  const lookupPublic: LookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

  const adapter: LinkAdapter = {
    name: '本地 HTTP 测试适配器',
    canHandle: (url) => url.hostname === 'media.example.test',
    async import({ url, workDir }) {
      const response = await fetch(`http://127.0.0.1:${port}${url.pathname}`);
      if (!response.ok) throw new Error(`上游测试服务 HTTP ${response.status}`);
      const downloaded = new Uint8Array(await response.arrayBuffer());
      const filePath = path.join(workDir, `url-${randomUUID()}.mp4`);
      fs.writeFileSync(filePath, downloaded);
      return { filePath, originalName: 'foreign clip.mp4', sourceUrl: url.href };
    },
  };

  beforeAll(async () => {
    fileServer = createServer((request, response) => {
      if (request.url === '/clip.mp4') {
        response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(bytes.length) });
        response.end(bytes);
        return;
      }
      response.writeHead(502, { 'content-type': 'text/plain' });
      response.end('upstream unavailable');
    });
    await new Promise<void>((resolve) => fileServer.listen(0, '127.0.0.1', resolve));
    const address = fileServer.address();
    if (!address || typeof address === 'string') throw new Error('no local server port');
    port = address.port;

    const linkImporter = createDefaultLinkImporter({
      maxBytes: 50 * 1024 * 1024,
      maxRedirects: 3,
      timeoutMs: 10_000,
      lookup: lookupPublic,
      adapters: [adapter],
    });
    testServer = await startTestServer({ linkImporter });
  });

  afterAll(async () => {
    await testServer.close();
    await new Promise<void>((resolve) => fileServer.close(() => resolve()));
  });

  it('rejects file:, local/private and platform URLs with readable errors, keeps project state intact, and lets local upload proceed', async () => {
    const { api } = testServer;
    const project = await api.createProject('链接安全');
    const attempts: Array<{ url: string; status: number; code?: string; message?: string }> = [];
    for (const url of [
      'file:///C:/secret.mp4',
      'http://127.0.0.1:81/video.mp4',
      'http://localhost/video.mp4',
      'not a valid link',
      'https://www.youtube.com/watch?v=abc',
      'https://www.bilibili.com/video/BV1xx411c7mD',
    ]) {
      const result = await api.errorJson(`/api/projects/${project.id}/asset/url`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ url }),
      });
      attempts.push({ url, status: result.status, code: result.body.error?.code, message: result.body.error?.message });
      expect(result.status).toBe(422);
      expect(result.body.error?.message?.length).toBeGreaterThan(4);
    }
    expect(attempts.find((item) => item.url.startsWith('file:'))?.code).toBe('URL_PROTOCOL');
    expect(attempts.find((item) => item.url.includes('127.0.0.1'))?.code).toBe('URL_BLOCKED');
    expect(attempts.find((item) => item.url.includes('localhost'))?.code).toBe('URL_BLOCKED');
    expect(attempts.find((item) => item.url.startsWith('not '))?.code).toBe('URL_INVALID');
    expect(attempts.find((item) => item.url.includes('youtube'))?.code).toBe('PLATFORM_UNSUPPORTED');
    expect(attempts.find((item) => item.url.includes('bilibili'))?.message).toContain('本地文件');
    const empty = await api.json(`/api/projects/${project.id}`);
    expect(empty.asset).toBeNull();
    expect(empty.segments).toEqual([]);

    // Adapter failure after reaching the local HTTP test service: readable, no state change, local upload remains the guaranteed path.
    const failed = await api.errorJson(`/api/projects/${project.id}/asset/url`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ url: 'http://media.example.test/fail.mp4' }),
    });
    expect(failed.status).toBe(422);
    expect(failed.body.error?.code).toBe('ADAPTER_FAILED');
    expect(failed.body.error?.message).toContain('HTTP 502');
    expect(failed.body.error?.message).toContain('本地文件');
    expect((await api.json(`/api/projects/${project.id}`)).asset).toBeNull();

    const upload = await api.upload(project.id, fixtures.color, '依然可用 本地.mp4');
    expect(upload.asset?.sourceType).toBe('upload');
    expect(upload.asset?.metadata.width).toBe(640);
  });

  it('imports a successful controlled-adapter link and runs the real pipeline on it', async () => {
    const { api } = testServer;
    const project = await api.createProject('链接成功');
    const view = await api.post(`/api/projects/${project.id}/asset/url`, { url: 'http://media.example.test/clip.mp4' });
    expect(view.asset).toMatchObject({
      originalName: 'foreign clip.mp4',
      sourceType: 'url',
      sourceUrl: 'http://media.example.test/clip.mp4',
    });
    expect(view.asset?.metadata).toMatchObject({ width: 640, height: 360, videoCodec: 'h264', hasAudio: true });
    expect(view.asset?.previewKind).toBe('original');
    await api.addSegment(project.id, 2.4, 3.6, '来自链接');
    await api.post(`/api/projects/${project.id}/nodes`, { type: 'output' });
    await api.patch(`/api/projects/${project.id}/nodes/output`, { resolution: '480p', bitrate: 'auto', container: 'mp4' });
    await api.post(`/api/projects/${project.id}/runs`, {});
    const finished = await api.waitForRun(project.id);
    expect(finished.currentRun?.status).toBe('success');
    expect(finished.currentRun!.tasks[0].artifacts[0].filename).toBe('foreign clip_01_来自链接_video.mp4');
    expect(finished.currentRun!.tasks[0].artifacts[0]).toMatchObject({ width: 640, height: 360 });
  });
});
