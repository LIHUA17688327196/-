import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ZipArchive } from 'archiver';
import type { Capabilities } from '../shared/types.js';
import { AppError } from './errors.js';
import { createFfmpegExecutor } from './executor.js';
import { createDefaultLinkImporter, type LinkAdapter, type LinkImporter } from './links.js';
import { MediaService } from './media.js';
import { resolveBinaries, type MediaBinaries } from './binaries.js';
import { buildZipFilename, dedupeFilenames } from './naming.js';
import { ProjectStore } from './store.js';
import type { TaskExecutor } from './models.js';
import { isRunStale } from './views.js';

const APP_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

export interface BuildAppOptions {
  dataDir?: string;
  binaries?: MediaBinaries;
  executor?: TaskExecutor;
  linkImporter?: LinkImporter;
  linkAdapters?: LinkAdapter[];
  staticDir?: string | false;
  maxUploadMb?: number;
  maxUrlDownloadMb?: number;
  linkTimeoutSec?: number;
  maxRedirects?: number;
  ttlMinutes?: number;
  sweepIntervalMs?: number;
  logger?: boolean;
  platformPages?: boolean;
  platformNote?: string;
}

export interface BuiltApp {
  app: FastifyInstance;
  store: ProjectStore;
  media: MediaService;
  binaries: MediaBinaries;
  capabilities: Capabilities;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'INVALID_BODY', '请求内容格式无效，应为 JSON 对象。');
  }
  return value as Record<string, unknown>;
}

function encodeRFC5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function asciiFilenameFallback(filename: string): string {
  const ext = path.extname(filename);
  const safeExt = /^\.[a-zA-Z0-9]{1,8}$/.test(ext) ? ext : '';
  const stem = filename.slice(0, filename.length - ext.length).replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_').trim();
  return `${stem || 'download'}${safeExt}`;
}

export function contentDisposition(filename: string, inline: boolean): string {
  return `${inline ? 'inline' : 'attachment'}; filename="${asciiFilenameFallback(filename)}"; filename*=UTF-8''${encodeRFC5987(filename)}`;
}

function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  if (!header.startsWith('bytes=')) return 'invalid';
  const spec = header.slice(6).split(',')[0]?.trim() ?? '';
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return 'invalid';
  const [, startRaw, endRaw] = match;
  if (!startRaw && !endRaw) return 'invalid';
  if (!startRaw) {
    const suffixLength = Number(endRaw);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return 'invalid';
    return { start: Math.max(0, size - suffixLength), end: size - 1 };
  }
  const start = Number(startRaw);
  let end = endRaw ? Number(endRaw) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= size || start < 0) return 'invalid';
  end = Math.min(end, size - 1);
  if (end < start) return 'invalid';
  return { start, end };
}

async function streamFile(
  request: FastifyRequest,
  reply: FastifyReply,
  filePath: string,
  mimeType: string,
  headers: Record<string, string> = {},
): Promise<void> {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    throw new AppError(404, 'FILE_NOT_FOUND', '文件不存在或已被清理，请重新运行。');
  }
  if (!stat.isFile() || stat.size <= 0) {
    throw new AppError(404, 'FILE_NOT_FOUND', '文件为空或不可用，请重新运行。');
  }
  const size = stat.size;
  const parsed = parseRange(request.headers.range, size);
  if (parsed === 'invalid') {
    reply.code(416).header('Content-Range', `bytes */${size}`);
    await reply.send();
    return;
  }
  const range = parsed;
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  const status = range ? 206 : 200;
  const responseHeaders: Record<string, string | number> = {
    'Content-Type': mimeType,
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=600',
    ...headers,
  };
  if (range) responseHeaders['Content-Range'] = `bytes ${start}-${end}/${size}`;

  reply.hijack();
  reply.raw.writeHead(status, responseHeaders);
  if (request.method === 'HEAD') {
    reply.raw.end();
    return;
  }
  const stream = fs.createReadStream(filePath, { start, end });
  reply.raw.on('close', () => stream.destroy());
  stream.on('error', () => reply.raw.destroy());
  stream.pipe(reply.raw);
}

function streamZip(
  reply: FastifyReply,
  entries: Array<{ path: string; name: string }>,
  filename: string,
  partial: boolean,
): void {
  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': contentDisposition(filename, false),
    'Cache-Control': 'no-store',
    'X-Delivery-Status': partial ? 'partial' : 'complete',
  });
  const archive = new ZipArchive({ zlib: { level: 6 } });
  let closed = false;
  archive.on('warning', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') reply.raw.destroy(error);
  });
  archive.on('error', (error: Error) => {
    if (!reply.raw.destroyed) reply.raw.destroy(error);
  });
  reply.raw.on('close', () => {
    closed = true;
    try {
      archive.abort();
    } catch {
      // ignore
    }
  });
  archive.pipe(reply.raw);
  for (const entry of entries) archive.file(entry.path, { name: entry.name });
  archive.finalize().catch((error) => {
    if (!closed) reply.raw.destroy(error as Error);
  });
}

export async function buildApp(options: BuildAppOptions = {}): Promise<BuiltApp> {
  const binaries = options.binaries ?? resolveBinaries();
  const dataDir = path.resolve(options.dataDir ?? process.env.SUIXIN_DATA_DIR ?? path.join(process.cwd(), '.tmp', 'suixin-data'));
  const maxUploadMb = options.maxUploadMb ?? envNumber('SUIXIN_MAX_UPLOAD_MB', 1024);
  const maxUrlDownloadMb = options.maxUrlDownloadMb ?? envNumber('SUIXIN_MAX_URL_MB', 300);
  const linkTimeoutSec = options.linkTimeoutSec ?? envNumber('SUIXIN_LINK_TIMEOUT_SEC', 120);
  const maxRedirects = options.maxRedirects ?? envNumber('SUIXIN_MAX_REDIRECTS', 3);
  const ttlMinutes = options.ttlMinutes ?? envNumber('SUIXIN_TTL_MINUTES', 180);
  const platformPages = options.platformPages ?? false;
  const capabilities: Capabilities = {
    ffmpeg: true,
    ffprobe: true,
    directLinks: true,
    platformPages,
    maxUploadMb,
    maxUrlDownloadMb,
    linkTimeoutSec,
    platformNote:
      options.platformNote ??
      '网页直链为实验性增强路径；YouTube / Bilibili 页面解析未启用。演示请优先使用本地文件。',
  };

  const media = new MediaService(binaries);
  const linkImporter =
    options.linkImporter ??
    createDefaultLinkImporter({
      maxBytes: maxUrlDownloadMb * 1024 * 1024,
      maxRedirects,
      timeoutMs: linkTimeoutSec * 1000,
      adapters: options.linkAdapters,
    });
  const executor = options.executor ?? createFfmpegExecutor(binaries);
  const store = new ProjectStore({
    dataDir,
    media,
    executor,
    capabilities,
    linkImporter,
    ttlMs: ttlMinutes * 60 * 1000,
    sweepIntervalMs: options.sweepIntervalMs,
  });

  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 2 * 1024 * 1024 });

  await app.register(fastifyMultipart, {
    limits: {
      fileSize: Math.floor(maxUploadMb * 1024 * 1024),
      files: 1,
      fields: 8,
      parts: 12,
      fieldSize: 16 * 1024,
    },
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    return payload;
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message, validation: error.validation },
      });
    }
    const err = error as { code?: string; statusCode?: number; message?: string };
    if (err.code === 'FST_REQ_FILE_TOO_LARGE' || err.statusCode === 413) {
      return reply.code(413).send({
        error: { code: 'UPLOAD_TOO_LARGE', message: `文件超过上传大小上限（${maxUploadMb} MB）。请压缩素材或调整 SUIXIN_MAX_UPLOAD_MB。` },
      });
    }
    if (err.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || err.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || err.statusCode === 400) {
      return reply.code(400).send({
        error: { code: 'INVALID_REQUEST', message: '请求格式无效，请检查提交的数据。' },
      });
    }
    console.error('[server] 未处理的错误:', error);
    return reply.code(500).send({
      error: { code: 'INTERNAL_ERROR', message: '服务器处理请求时发生错误，请稍后重试。' },
    });
  });

  // ---------- health & project lifecycle ----------
  app.get('/api/health', async () => ({
    ok: true,
    service: 'web-suixin',
    version: APP_VERSION,
    binaries: { ffmpeg: true, ffprobe: true },
    capabilities,
  }));

  app.post('/api/projects', async (request) => {
    const body = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {};
    const name = typeof body.name === 'string' ? body.name : undefined;
    return store.createProject(name);
  });

  app.get('/api/projects/:projectId', async (request) => {
    const { projectId } = request.params as { projectId: string };
    return store.snapshot(projectId);
  });

  app.patch('/api/projects/:projectId', async (request) => {
    const { projectId } = request.params as { projectId: string };
    const body = asRecord(request.body);
    return store.setName(projectId, body.name);
  });

  // ---------- asset import ----------
  app.post('/api/projects/:projectId/asset', async (request, reply) => {
    const { projectId } = request.params as { projectId: string };
    const { uploadPath } = store.makeUploadPath(projectId);
    let file;
    try {
      file = await request.file();
    } catch (error) {
      try {
        fs.rmSync(uploadPath, { force: true });
      } catch {
        // ignore
      }
      throw error;
    }
    if (!file) {
      throw new AppError(422, 'NO_FILE', '请选择要上传的视频文件。');
    }
    let size = 0;
    try {
      await pipeline(file.file, fs.createWriteStream(uploadPath));
      if (file.file.truncated) {
        throw new AppError(413, 'UPLOAD_TOO_LARGE', `文件超过上传大小上限（${maxUploadMb} MB）。请压缩素材或调整 SUIXIN_MAX_UPLOAD_MB。`);
      }
      size = (await fs.promises.stat(uploadPath)).size;
    } catch (error) {
      fs.rmSync(uploadPath, { force: true });
      if (error instanceof AppError) throw error;
      const err = error as { code?: string; message?: string };
      if (err.code === 'FST_REQ_FILE_TOO_LARGE' || err.code === 'FST_FILES_LIMIT' || (err.message ?? '').includes('File too large')) {
        throw new AppError(413, 'UPLOAD_TOO_LARGE', `文件超过上传大小上限（${maxUploadMb} MB）。请压缩素材或调整 SUIXIN_MAX_UPLOAD_MB。`);
      }
      throw error;
    }
    const view = await store.importAsset(projectId, {
      inputPath: uploadPath,
      originalName: file.filename || '未命名视频',
      sourceType: 'upload',
      sourceUrl: null,
      size,
    });
    return reply.code(201).send(view);
  });

  app.post('/api/projects/:projectId/asset/url', async (request) => {
    const { projectId } = request.params as { projectId: string };
    const body = asRecord(request.body);
    return store.importFromUrl(projectId, body.url);
  });

  app.delete('/api/projects/:projectId/asset', async (request) => {
    const { projectId } = request.params as { projectId: string };
    return store.removeAsset(projectId);
  });

  // ---------- segments ----------
  app.post('/api/projects/:projectId/segments', async (request) => {
    const { projectId } = request.params as { projectId: string };
    const body = asRecord(request.body);
    return store.addSegment(projectId, { start: body.start, end: body.end, name: body.name });
  });

  app.patch('/api/projects/:projectId/segments/:segmentId', async (request) => {
    const { projectId, segmentId } = request.params as { projectId: string; segmentId: string };
    const body = asRecord(request.body);
    return store.updateSegment(projectId, segmentId, { name: body.name, start: body.start, end: body.end });
  });

  app.delete('/api/projects/:projectId/segments/:segmentId', async (request) => {
    const { projectId, segmentId } = request.params as { projectId: string; segmentId: string };
    return store.deleteSegment(projectId, segmentId);
  });

  // ---------- settings & optional nodes ----------
  app.patch('/api/projects/:projectId/settings', async (request) => {
    const { projectId } = request.params as { projectId: string };
    const body = asRecord(request.body);
    return store.updateSettings(projectId, {
      concurrency: body.concurrency,
      minSegmentDuration: body.minSegmentDuration,
    });
  });

  app.post('/api/projects/:projectId/nodes', async (request) => {
    const { projectId } = request.params as { projectId: string };
    const body = asRecord(request.body);
    return store.addNode(projectId, body.type);
  });

  app.patch('/api/projects/:projectId/nodes/:type', async (request) => {
    const { projectId, type } = request.params as { projectId: string; type: string };
    const body = asRecord(request.body);
    return store.updateNode(projectId, type, body);
  });

  app.delete('/api/projects/:projectId/nodes/:type', async (request) => {
    const { projectId, type } = request.params as { projectId: string; type: string };
    return store.removeNode(projectId, type);
  });

  app.post('/api/projects/:projectId/edges', async () => store.rejectEdge());

  // ---------- runs ----------
  app.post('/api/projects/:projectId/runs', async (request) => {
    const { projectId } = request.params as { projectId: string };
    return store.startRun(projectId);
  });

  app.post('/api/projects/:projectId/runs/:runId/tasks/:taskId/retry', async (request) => {
    const { projectId, runId, taskId } = request.params as { projectId: string; runId: string; taskId: string };
    return store.retryTask(projectId, runId, taskId);
  });

  // ---------- live events (SSE) ----------
  app.get('/api/projects/:projectId/events', async (request, reply) => {
    const { projectId } = request.params as { projectId: string };
    store.getProject(projectId); // validates before hijacking
    reply.hijack();
    request.socket.setNoDelay(true);
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const write = (chunk: string) => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return;
      reply.raw.write(chunk);
    };
    write('retry: 1500\n\n');
    let closed = false;
    let heartbeat: NodeJS.Timeout | null = null;
    let unsubscribe: (() => void) | null = null;
    const stop = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      unsubscribe?.();
      if (!reply.raw.writableEnded) reply.raw.end();
    };
    try {
      const initial = store.snapshot(projectId);
      write(`event: snapshot\ndata: ${JSON.stringify(initial)}\n\n`);
      unsubscribe = store.subscribe(projectId, (view) => {
        write(`event: snapshot\ndata: ${JSON.stringify(view)}\n\n`);
      });
      heartbeat = setInterval(() => write(': ping\n\n'), 15_000);
      heartbeat.unref?.();
      request.raw.on('close', stop);
      reply.raw.on('error', stop);
      reply.raw.on('close', stop);
    } catch (error) {
      stop();
    }
    return reply;
  });

  // ---------- asset media ----------
  app.get('/api/projects/:projectId/assets/:assetId/preview', async (request, reply) => {
    const { projectId, assetId } = request.params as { projectId: string; assetId: string };
    const project = store.getProject(projectId);
    if (!project.asset || project.asset.id !== assetId) throw new AppError(404, 'ASSET_NOT_FOUND', '素材不存在，可能已被替换或移除。');
    await streamFile(request, reply, project.asset.previewPath, 'video/mp4', {
      'Content-Disposition': contentDisposition('preview.mp4', true),
    });
  });

  app.get('/api/projects/:projectId/assets/:assetId/thumbs/:index', async (request, reply) => {
    const { projectId, assetId, index: indexRaw } = request.params as { projectId: string; assetId: string; index: string };
    const project = store.getProject(projectId);
    if (!project.asset || project.asset.id !== assetId) throw new AppError(404, 'ASSET_NOT_FOUND', '素材不存在。');
    const index = Number(indexRaw);
    if (!Number.isInteger(index) || index < 0 || index >= project.asset.thumbnailPaths.length) {
      throw new AppError(404, 'THUMB_NOT_FOUND', '缩略图不存在。');
    }
    await streamFile(request, reply, project.asset.thumbnailPaths[index], 'image/jpeg', {
      'Cache-Control': 'private, max-age=3600',
    });
  });

  // ---------- artifacts & ZIP ----------
  const locateArtifact = (projectId: string, runId: string, taskId: string, artifactId: string) => {
    const project = store.getProject(projectId);
    const run = project.currentRun;
    if (!run || run.id !== runId) throw new AppError(404, 'RUN_NOT_FOUND', '这一轮运行结果已不存在，请查看最新一轮结果。');
    const task = run.tasks.find((item) => item.id === taskId);
    if (!task) throw new AppError(404, 'TASK_NOT_FOUND', '找不到对应的片段任务。');
    const artifact = task.artifacts.find((item) => item.id === artifactId);
    if (!artifact) throw new AppError(404, 'ARTIFACT_NOT_FOUND', '找不到对应的产物文件。');
    return artifact;
  };

  app.get('/api/projects/:projectId/runs/:runId/tasks/:taskId/artifacts/:artifactId/file', async (request, reply) => {
    const params = request.params as { projectId: string; runId: string; taskId: string; artifactId: string };
    const artifact = locateArtifact(params.projectId, params.runId, params.taskId, params.artifactId);
    await streamFile(request, reply, artifact.path, artifact.mimeType, {
      'Content-Disposition': contentDisposition(artifact.filename, true),
    });
  });

  app.get('/api/projects/:projectId/runs/:runId/tasks/:taskId/artifacts/:artifactId/download', async (request, reply) => {
    const params = request.params as { projectId: string; runId: string; taskId: string; artifactId: string };
    const artifact = locateArtifact(params.projectId, params.runId, params.taskId, params.artifactId);
    await streamFile(request, reply, artifact.path, artifact.mimeType, {
      'Content-Disposition': contentDisposition(artifact.filename, false),
    });
  });

  app.get('/api/projects/:projectId/runs/:runId/zip', async (request, reply) => {
    const { projectId, runId } = request.params as { projectId: string; runId: string };
    const project = store.getProject(projectId);
    const run = project.currentRun;
    if (!run || run.id !== runId) throw new AppError(404, 'RUN_NOT_FOUND', '这一轮运行结果已不存在。');
    if (isRunStale(project)) {
      throw new AppError(409, 'RUN_STALE', '配置已变更，当前结果已过期。请重新运行后再下载 ZIP。');
    }
    if (run.status === 'running') {
      throw new AppError(409, 'RUN_ACTIVE', '本轮运行尚未结束，请等待所有任务完成或失败后再下载 ZIP。');
    }
    const successfulArtifacts = run.tasks
      .filter((task) => task.status === 'success')
      .flatMap((task) => task.artifacts);
    if (successfulArtifacts.length === 0) {
      throw new AppError(409, 'NO_ARTIFACTS', '本轮没有成功产物，无法生成 ZIP。');
    }
    const names = dedupeFilenames(successfulArtifacts.map((artifact) => artifact.filename));
    const entries = successfulArtifacts.map((artifact, index) => ({ path: artifact.path, name: names[index] }));
    const failed = run.tasks.some((task) => task.status === 'failed');
    const filename = buildZipFilename(run.config.sourceOriginalName, failed);
    streamZip(reply, entries, filename, failed);
    return reply;
  });

  // ---------- built frontend (single-page app) ----------
  let indexHtmlPath: string | null = null;
  if (options.staticDir !== false) {
    const staticDir = path.resolve(options.staticDir ?? path.join(process.cwd(), 'dist', 'web'));
    const candidate = path.join(staticDir, 'index.html');
    if (fs.existsSync(candidate)) {
      indexHtmlPath = candidate;
      await app.register(fastifyStatic, {
        root: staticDir,
        prefix: '/',
        index: ['index.html'],
        cacheControl: false,
      });
    }
  }

  app.setNotFoundHandler(async (request, reply) => {
    if (request.url.startsWith('/api/') || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '请求的资源不存在。' } });
    }
    if (indexHtmlPath) {
      reply.header('Cache-Control', 'no-cache');
      return reply.code(200).type('text/html; charset=utf-8').send(fs.createReadStream(indexHtmlPath));
    }
    return reply.code(404).send({
      error: {
        code: 'FRONTEND_NOT_BUILT',
        message: '前端尚未构建。开发模式请打开 Vite 地址；生产模式请先运行 npm run build。',
      },
    });
  });

  app.addHook('onClose', async () => {
    store.close();
  });

  return { app, store, media, binaries, capabilities };
}

export function resolveDefaultStaticDir(): string {
  return path.resolve(process.cwd(), 'dist', 'web');
}

export function defaultDataDir(): string {
  return process.env.SUIXIN_DATA_DIR ?? path.join(os.tmpdir(), 'web-suixin-data');
}
