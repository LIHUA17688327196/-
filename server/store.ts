import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_AUDIO_CONFIG,
  DEFAULT_OUTPUT_CONFIG,
  DEFAULT_SETTINGS,
  MAX_SEGMENTS,
  OPTIONAL_NODE_ORDER,
} from '../shared/pipeline.js';
import type {
  AudioConfig,
  Capabilities,
  OptionalNodeType,
  OutputConfig,
  ProjectSettings,
  ProjectView,
  Segment,
  ValidationError,
} from '../shared/types.js';
import { AppError } from './errors.js';
import { shortId } from './ids.js';
import { LinkImportError, type LinkImporter } from './links.js';
import { MediaProbeError } from './ffprobe.js';
import { MediaService } from './media.js';
import { planOutputs } from './plan.js';
import type { Asset, Project, Run, RunConfig, Task, TaskExecutionContext, TaskExecutor, TaskProgressPatch } from './models.js';
import { computeConfigSignature, validateProject, validateOutputConfig } from './validation.js';
import { isRunStale, serializeProject } from './views.js';

export interface ProjectStoreOptions {
  dataDir: string;
  media: MediaService;
  executor: TaskExecutor;
  capabilities: Capabilities;
  linkImporter: LinkImporter;
  ttlMs?: number;
  sweepIntervalMs?: number;
}

type Listener = (view: ProjectView) => void;

const OUTPUT_RESOLUTIONS = new Set(['source', '1080p', '720p', '480p']);
const OUTPUT_BITRATES = new Set(['auto', '2', '4', '8']);
const OUTPUT_CONTAINERS = new Set(['mp4', 'webm']);
const AUDIO_MODES = new Set(['only', 'with-video']);
const AUDIO_FORMATS = new Set(['mp3', 'm4a', 'wav']);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function safeRemove(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (error) {
    console.warn(`[store] 清理临时文件失败 ${target}: ${(error as Error).message}`);
  }
}

export class ProjectStore {
  readonly dataDir: string;
  readonly media: MediaService;
  readonly executor: TaskExecutor;
  readonly capabilities: Capabilities;
  readonly linkImporter: LinkImporter;
  readonly ttlMs: number;
  private readonly projects = new Map<string, Project>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly timer: NodeJS.Timeout | null;

  constructor(options: ProjectStoreOptions) {
    this.dataDir = options.dataDir;
    this.media = options.media;
    this.executor = options.executor;
    this.capabilities = options.capabilities;
    this.linkImporter = options.linkImporter;
    this.ttlMs = options.ttlMs ?? 3 * 60 * 60 * 1000;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const sweepInterval = options.sweepIntervalMs ?? 60_000;
    if (sweepInterval > 0) {
      this.timer = setInterval(() => this.sweep(), sweepInterval);
      this.timer.unref?.();
    } else {
      this.timer = null;
    }
  }

  private now(): string {
    return new Date().toISOString();
  }

  private touch(project: Project, bumpRevision = true): void {
    const timestamp = this.now();
    project.updatedAt = timestamp;
    project.lastAccessedAt = Date.now();
    if (bumpRevision) project.revision += 1;
  }

  private snapshotUnsafe(project: Project): ProjectView {
    return serializeProject(project, this.capabilities);
  }

  private notify(project: Project): void {
    const set = this.listeners.get(project.id);
    if (!set || set.size === 0) return;
    const view = this.snapshotUnsafe(project);
    for (const listener of [...set]) {
      try {
        listener(view);
      } catch (error) {
        console.warn(`[store] SSE listener 失败: ${(error as Error).message}`);
      }
    }
  }

  createProject(name?: string): ProjectView {
    const id = shortId('p');
    const cleanName = (name ?? '').trim().slice(0, 60) || '未命名视频批次';
    const timestamp = this.now();
    const project: Project = {
      id,
      name: cleanName,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastAccessedAt: Date.now(),
      revision: 1,
      dir: path.join(this.dataDir, id),
      asset: null,
      segments: [],
      segmentSeq: 0,
      nodes: { output: null, audio: null },
      settings: { ...DEFAULT_SETTINGS },
      currentRun: null,
      runSeq: 0,
    };
    fs.mkdirSync(path.join(project.dir, 'uploads'), { recursive: true });
    this.projects.set(id, project);
    return this.snapshotUnsafe(project);
  }

  getProject(id: string): Project {
    const project = this.projects.get(id);
    if (!project) {
      throw new AppError(404, 'PROJECT_NOT_FOUND', '项目不存在或临时会话已过期，请刷新页面开始新的单页会话。');
    }
    project.lastAccessedAt = Date.now();
    return project;
  }

  snapshot(id: string): ProjectView {
    return this.snapshotUnsafe(this.getProject(id));
  }

  assertEditable(project: Project): void {
    if (project.currentRun?.status === 'running') {
      throw new AppError(409, 'RUN_LOCKED', '运行进行中，素材、区间、节点与参数已锁定。请等待本轮结束。');
    }
  }

  subscribe(id: string, listener: Listener): () => void {
    const project = this.getProject(id);
    let set = this.listeners.get(project.id);
    if (!set) {
      set = new Set();
      this.listeners.set(project.id, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(id);
    };
  }

  private requireOptionalType(type: unknown): OptionalNodeType {
    if (type !== 'output' && type !== 'audio') {
      throw new AppError(422, 'INVALID_NODE_TYPE', '只能操作「输出规格」与「提取音频」两个可选节点。');
    }
    if (!OPTIONAL_NODE_ORDER.includes(type)) {
      throw new AppError(422, 'INVALID_NODE_TYPE', '不支持的可选节点类型。');
    }
    return type;
  }

  private removeCurrentRunFiles(project: Project): void {
    if (!project.currentRun) return;
    safeRemove(path.join(project.dir, 'runs', project.currentRun.id));
  }

  private clearCurrentContent(project: Project): void {
    if (project.asset) safeRemove(project.asset.dir);
    safeRemove(path.join(project.dir, 'runs'));
    project.asset = null;
    project.segments = [];
    project.segmentSeq = 0;
    project.currentRun = null;
  }

  setName(projectId: string, name: unknown): ProjectView {
    const project = this.getProject(projectId);
    if (typeof name !== 'string') throw new AppError(422, 'INVALID_NAME', '项目名称必须是文本。');
    const clean = name.trim();
    if (!clean) throw new AppError(422, 'INVALID_NAME', '项目名称不能为空。');
    if (Array.from(clean).length > 60) throw new AppError(422, 'INVALID_NAME', '项目名称不能超过 60 个字符。');
    if (clean !== project.name) {
      project.name = clean;
      this.touch(project);
      this.notify(project);
    }
    return this.snapshotUnsafe(project);
  }

  makeUploadPath(projectId: string): { project: Project; uploadPath: string } {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    const uploadDir = path.join(project.dir, 'uploads');
    fs.mkdirSync(uploadDir, { recursive: true });
    return { project, uploadPath: path.join(uploadDir, `${shortId('u')}.upload`) };
  }

  async importAsset(
    projectId: string,
    input: { inputPath: string; originalName: string; sourceType: 'upload' | 'url'; sourceUrl: string | null; size: number },
  ): Promise<ProjectView> {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    if (!(input.size > 0)) {
      safeRemove(input.inputPath);
      throw new AppError(422, 'EMPTY_UPLOAD', '上传的文件为空，请选择有效的视频文件。');
    }
    const assetId = shortId('a');
    const assetDir = path.join(project.dir, 'assets', assetId);
    let asset: Asset;
    try {
      asset = await this.media.prepareAsset(project.dir, {
        assetId,
        inputPath: input.inputPath,
        originalName: input.originalName,
        sourceType: input.sourceType,
        sourceUrl: input.sourceUrl,
        size: input.size,
      });
    } catch (error) {
      safeRemove(assetDir);
      safeRemove(input.inputPath);
      if (error instanceof MediaProbeError) {
        throw new AppError(422, 'INVALID_MEDIA', error.message);
      }
      throw error;
    }

    // Re-check the lock after the async media work, just in case a run began meanwhile.
    if (project.currentRun?.status === 'running') {
      safeRemove(assetDir);
      throw new AppError(409, 'RUN_LOCKED', '运行进行中，素材已锁定，未替换当前素材。');
    }
    this.clearCurrentContent(project);
    project.asset = asset;
    project.segments = [];
    project.currentRun = null;
    project.segmentSeq = 0;
    this.touch(project);
    this.notify(project);
    return this.snapshotUnsafe(project);
  }

  async importFromUrl(projectId: string, rawUrl: unknown): Promise<ProjectView> {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    if (typeof rawUrl !== 'string') throw new AppError(422, 'URL_INVALID', '请输入有效的视频链接。');
    const uploadDir = path.join(project.dir, 'uploads');
    fs.mkdirSync(uploadDir, { recursive: true });
    let result;
    try {
      result = await this.linkImporter.importFromUrl(rawUrl, uploadDir);
    } catch (error) {
      if (error instanceof LinkImportError) {
        throw new AppError(422, error.code, error.message);
      }
      throw error;
    }
    let size = 0;
    try {
      size = (await fs.promises.stat(result.filePath)).size;
    } catch {
      throw new AppError(422, 'ADAPTER_FAILED', '链接解析没有生成可用的文件，请改用本地文件。');
    }
    if (size > this.capabilities.maxUrlDownloadMb * 1024 * 1024) {
      safeRemove(result.filePath);
      throw new AppError(422, 'URL_TOO_LARGE', '链接下载的文件超过大小上限，已拒绝。请改用本地文件。');
    }
    try {
      return await this.importAsset(projectId, {
        inputPath: result.filePath,
        originalName: result.originalName,
        sourceType: 'url',
        sourceUrl: result.sourceUrl,
        size,
      });
    } catch (error) {
      // On success the file was moved into the asset dir; on failure remove any leftover scratch file.
      safeRemove(result.filePath);
      throw error;
    }
  }

  removeAsset(projectId: string): ProjectView {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    if (!project.asset) throw new AppError(409, 'NO_ASSET', '当前没有可移除的素材。');
    this.clearCurrentContent(project);
    this.touch(project);
    this.notify(project);
    return this.snapshotUnsafe(project);
  }

  private sortSegments(project: Project): void {
    project.segments.sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id));
  }

  addSegment(
    projectId: string,
    input: { start: unknown; end: unknown; name?: unknown },
  ): { project: ProjectView; segmentId: string } {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    if (!project.asset) throw new AppError(409, 'NO_ASSET', '请先导入素材，再标记区间。');
    if (project.segments.length >= MAX_SEGMENTS) {
      const error: ValidationError = {
        node: 'mark',
        field: 'segments',
        code: 'segments-limit',
        message: `一次最多标记 ${MAX_SEGMENTS} 个区间，已达到上限。`,
      };
      throw new AppError(422, 'SEGMENTS_LIMIT', error.message, [error]);
    }
    if (!isFiniteNumber(input.start) || !isFiniteNumber(input.end)) {
      throw new AppError(422, 'INVALID_TIME', '区间起止时间必须是有效数字。');
    }
    let name: string;
    let defaultNameUsed = false;
    if (input.name === undefined || input.name === null) {
      name = `片段 ${String(project.segmentSeq + 1).padStart(2, '0')}`;
      defaultNameUsed = true;
    } else if (typeof input.name === 'string') {
      name = input.name.trim();
      if (!name) throw new AppError(422, 'INVALID_SEGMENT_NAME', '片段名称不能为空。');
      if (Array.from(name).length > 60) throw new AppError(422, 'INVALID_SEGMENT_NAME', '片段名称不能超过 60 个字符。');
    } else {
      throw new AppError(422, 'INVALID_SEGMENT_NAME', '片段名称必须是文本。');
    }
    if (defaultNameUsed || input.name !== undefined) project.segmentSeq += 1;
    const segment: Segment = {
      id: shortId('s'),
      name,
      start: input.start,
      end: input.end,
    };
    project.segments.push(segment);
    this.sortSegments(project);
    this.touch(project);
    this.notify(project);
    return { project: this.snapshotUnsafe(project), segmentId: segment.id };
  }

  updateSegment(
    projectId: string,
    segmentId: string,
    patch: { name?: unknown; start?: unknown; end?: unknown },
  ): ProjectView {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    const segment = project.segments.find((item) => item.id === segmentId);
    if (!segment) throw new AppError(404, 'SEGMENT_NOT_FOUND', '这个片段已不存在，可能已被删除。');
    if (patch.name !== undefined) {
      if (typeof patch.name !== 'string') throw new AppError(422, 'INVALID_SEGMENT_NAME', '片段名称必须是文本。');
      const name = patch.name.trim();
      if (!name) {
        const error: ValidationError = {
          node: 'mark',
          segmentId,
          field: 'name',
          code: 'segment-name-empty',
          message: '片段名称不能为空。',
        };
        throw new AppError(422, 'INVALID_SEGMENT_NAME', error.message, [error]);
      }
      if (Array.from(name).length > 60) {
        const error: ValidationError = {
          node: 'mark',
          segmentId,
          field: 'name',
          code: 'segment-name-long',
          message: '片段名称不能超过 60 个字符。',
        };
        throw new AppError(422, 'INVALID_SEGMENT_NAME', error.message, [error]);
      }
      segment.name = name;
    }
    if (patch.start !== undefined) {
      if (!isFiniteNumber(patch.start)) throw new AppError(422, 'INVALID_TIME', '入点必须是有效数字。');
      segment.start = patch.start;
    }
    if (patch.end !== undefined) {
      if (!isFiniteNumber(patch.end)) throw new AppError(422, 'INVALID_TIME', '出点必须是有效数字。');
      segment.end = patch.end;
    }
    this.sortSegments(project);
    this.touch(project);
    this.notify(project);
    return this.snapshotUnsafe(project);
  }

  deleteSegment(projectId: string, segmentId: string): ProjectView {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    const index = project.segments.findIndex((item) => item.id === segmentId);
    if (index === -1) throw new AppError(404, 'SEGMENT_NOT_FOUND', '这个片段已不存在，可能已被删除。');
    project.segments.splice(index, 1);
    this.touch(project);
    this.notify(project);
    return this.snapshotUnsafe(project);
  }

  updateSettings(projectId: string, patch: { concurrency?: unknown; minSegmentDuration?: unknown }): ProjectView {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    const next: ProjectSettings = { ...project.settings };
    if (patch.concurrency !== undefined) {
      if (typeof patch.concurrency !== 'number' || !Number.isInteger(patch.concurrency) || patch.concurrency < 1 || patch.concurrency > 4) {
        const error: ValidationError = {
          node: 'mark',
          field: 'settings.concurrency',
          code: 'invalid-concurrency',
          message: '并发数需为 1–4 之间的整数。',
        };
        throw new AppError(422, 'INVALID_SETTINGS', error.message, [error]);
      }
      next.concurrency = patch.concurrency;
    }
    if (patch.minSegmentDuration !== undefined) {
      if (
        typeof patch.minSegmentDuration !== 'number' ||
        !Number.isFinite(patch.minSegmentDuration) ||
        patch.minSegmentDuration < 0.1 ||
        patch.minSegmentDuration > 30
      ) {
        const error: ValidationError = {
          node: 'mark',
          field: 'settings.minSegmentDuration',
          code: 'invalid-min-duration',
          message: '最小时长需设置在 0.1–30 秒之间。',
        };
        throw new AppError(422, 'INVALID_SETTINGS', error.message, [error]);
      }
      next.minSegmentDuration = Math.round(patch.minSegmentDuration * 1000) / 1000;
    }
    project.settings = next;
    this.touch(project);
    this.notify(project);
    return this.snapshotUnsafe(project);
  }

  addNode(projectId: string, type: unknown): ProjectView {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    const nodeType = this.requireOptionalType(type);
    if (project.nodes[nodeType]) {
      throw new AppError(409, 'NODE_EXISTS', `「${nodeType === 'output' ? '输出规格' : '提取音频'}」已添加，每种可选节点最多一个。`);
    }
    if (nodeType === 'output') project.nodes.output = { ...DEFAULT_OUTPUT_CONFIG };
    else project.nodes.audio = { ...DEFAULT_AUDIO_CONFIG };
    this.touch(project);
    this.notify(project);
    return this.snapshotUnsafe(project);
  }

  removeNode(projectId: string, type: unknown): ProjectView {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    const nodeType = this.requireOptionalType(type);
    if (!project.nodes[nodeType]) {
      throw new AppError(409, 'NODE_MISSING', '这个可选节点尚未添加，无法移除。');
    }
    project.nodes[nodeType] = null;
    this.touch(project);
    this.notify(project);
    return this.snapshotUnsafe(project);
  }

  updateNode(projectId: string, type: unknown, patch: Record<string, unknown>): ProjectView {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    const nodeType = this.requireOptionalType(type);
    if (!project.nodes[nodeType]) throw new AppError(409, 'NODE_MISSING', '请先添加这个可选节点。');

    if (nodeType === 'output') {
      const current = project.nodes.output as OutputConfig;
      const next: OutputConfig = { ...current };
      if (patch.resolution !== undefined) {
        if (typeof patch.resolution !== 'string' || !OUTPUT_RESOLUTIONS.has(patch.resolution)) {
          throw new AppError(422, 'INVALID_OUTPUT_CONFIG', '分辨率仅支持：原始 / 1080p / 720p / 480p。');
        }
        next.resolution = patch.resolution as OutputConfig['resolution'];
      }
      if (patch.bitrate !== undefined) {
        if (typeof patch.bitrate !== 'string' || !OUTPUT_BITRATES.has(patch.bitrate)) {
          throw new AppError(422, 'INVALID_OUTPUT_CONFIG', '视频码率仅支持：自动 / 2 Mbps / 4 Mbps / 8 Mbps。');
        }
        next.bitrate = patch.bitrate as OutputConfig['bitrate'];
      }
      if (patch.container !== undefined) {
        if (typeof patch.container !== 'string' || !OUTPUT_CONTAINERS.has(patch.container)) {
          throw new AppError(422, 'INVALID_OUTPUT_CONFIG', '容器仅支持 MP4 或 WebM。');
        }
        next.container = patch.container as OutputConfig['container'];
      }
      const problems = validateOutputConfig(next);
      if (problems.length > 0) throw new AppError(422, 'INVALID_OUTPUT_CONFIG', problems[0]);
      project.nodes.output = next;
    } else {
      const current = project.nodes.audio as AudioConfig;
      const next: AudioConfig = { ...current };
      if (patch.mode !== undefined) {
        if (typeof patch.mode !== 'string' || !AUDIO_MODES.has(patch.mode)) {
          throw new AppError(422, 'INVALID_AUDIO_CONFIG', '音频模式仅支持「仅提取音频」或「保留视频并额外提取音频」。');
        }
        next.mode = patch.mode as AudioConfig['mode'];
      }
      if (patch.format !== undefined) {
        if (typeof patch.format !== 'string' || !AUDIO_FORMATS.has(patch.format)) {
          throw new AppError(422, 'INVALID_AUDIO_CONFIG', '音频格式仅支持 MP3、M4A AAC 或 WAV。');
        }
        next.format = patch.format as AudioConfig['format'];
      }
      project.nodes.audio = next;
    }
    this.touch(project);
    this.notify(project);
    return this.snapshotUnsafe(project);
  }

  rejectEdge(): never {
    throw new AppError(422, 'INVALID_EDGE', '流程连线由固定主流程生成，不支持手动连接；现有流程未改变。');
  }

  startRun(projectId: string): ProjectView {
    const project = this.getProject(projectId);
    this.assertEditable(project);
    const errors = validateProject(project);
    if (errors.length > 0 || !project.asset) {
      throw new AppError(422, 'VALIDATION_FAILED', '配置校验未通过，尚未创建任何任务。请先修正标记的问题。', errors);
    }
    const oldRun = project.currentRun;
    if (oldRun) safeRemove(path.join(project.dir, 'runs', oldRun.id));

    const timestamp = this.now();
    const asset = project.asset;
    const config: RunConfig = {
      sourcePath: asset.sourcePath,
      sourceOriginalName: asset.originalName,
      sourceHasAudio: asset.metadata.hasAudio,
      sourceMetadata: { ...asset.metadata },
      output: project.nodes.output ? { ...project.nodes.output } : null,
      audio: project.nodes.audio ? { ...project.nodes.audio } : null,
      concurrency: project.settings.concurrency,
    };
    const outputs = planOutputs(config.output, config.audio);
    const runId = shortId('r');
    const runNumber = project.runSeq + 1;
    project.runSeq = runNumber;
    const tasks: Task[] = project.segments.map((segment, index) => ({
      id: shortId('t'),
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
      id: runId,
      number: runNumber,
      status: 'running',
      createdAt: timestamp,
      startedAt: timestamp,
      finishedAt: null,
      configSignature: computeConfigSignature(project),
      config,
      tasks,
    };
    project.currentRun = run;
    this.touch(project);
    const view = this.snapshotUnsafe(project);
    this.notify(project);
    queueMicrotask(() => {
      if (this.projects.get(project.id) === project && project.currentRun === run) this.pump(project);
    });
    return view;
  }

  private taskDir(project: Project, run: Run, task: Task): string {
    return path.join(project.dir, 'runs', run.id, 'tasks', task.id);
  }

  private reportTask(project: Project, run: Run, task: Task, patch: TaskProgressPatch): void {
    if (project.currentRun !== run || task.status !== 'processing') return;
    let changed = false;
    if (patch.stage !== undefined && patch.stage !== task.stage) {
      task.stage = patch.stage;
      changed = true;
    }
    if (patch.stageLabel !== undefined && patch.stageLabel !== task.stageLabel) {
      task.stageLabel = patch.stageLabel;
      changed = true;
    }
    if (patch.progress !== undefined) {
      const nextProgress = patch.progress === null ? null : Math.min(100, Math.max(0, Math.round(patch.progress)));
      if (nextProgress !== task.progress) {
        task.progress = nextProgress;
        changed = true;
      }
    }
    if (patch.artifacts !== undefined) {
      task.artifacts = patch.artifacts;
      changed = true;
    }
    if (changed) {
      this.touch(project, false);
      this.notify(project);
    }
  }

  private pump(project: Project): void {
    const run = project.currentRun;
    if (!run || run.status !== 'running') return;
    let active = run.tasks.filter((task) => task.status === 'processing').length;
    for (const task of run.tasks) {
      if (active >= run.config.concurrency) break;
      if (task.status !== 'queued') continue;
      active += 1;
      this.launchTask(project, run, task);
    }
    const noActive = !run.tasks.some((task) => task.status === 'processing');
    const noQueued = !run.tasks.some((task) => task.status === 'queued');
    if (noActive && noQueued) {
      this.finalizeRun(project, run);
    }
  }

  private launchTask(project: Project, run: Run, task: Task): void {
    task.status = 'processing';
    task.attempts += 1;
    task.stage = 'prepare';
    task.stageLabel = '准备任务';
    task.progress = null;
    task.error = null;
    task.artifacts = [];
    this.touch(project, false);
    const outputDir = this.taskDir(project, run, task);
    safeRemove(outputDir);
    this.notify(project);

    const context: TaskExecutionContext = {
      projectId: project.id,
      projectDir: project.dir,
      run,
      task,
      sourcePath: run.config.sourcePath,
      outputDir,
      report: (patch) => this.reportTask(project, run, task, patch),
    };

    Promise.resolve()
      .then(() => this.executor(context))
      .then((artifacts) => {
        if (project.currentRun !== run || task.status !== 'processing') return;
        task.artifacts = Array.isArray(artifacts) ? artifacts : [];
        task.status = 'success';
        task.stage = 'done';
        task.stageLabel = '完成';
        task.progress = 100;
        task.error = null;
        this.afterTaskSettled(project, run);
      })
      .catch((error: unknown) => {
        if (project.currentRun !== run || task.status !== 'processing') return;
        const stage = task.stage;
        const stageLabel = task.stageLabel;
        const message = error instanceof Error ? error.message : String(error);
        task.status = 'failed';
        task.stage = 'failed';
        task.stageLabel = '失败';
        task.error = { stage, stageLabel, message: message || '任务执行失败，但没有返回更多信息。' };
        task.artifacts = [];
        this.afterTaskSettled(project, run);
      });
  }

  private afterTaskSettled(project: Project, run: Run): void {
    if (project.currentRun !== run) return;
    const finished = !run.tasks.some((task) => task.status === 'queued' || task.status === 'processing');
    if (finished) {
      this.finalizeRun(project, run);
      return;
    }
    this.pump(project);
    this.touch(project, false);
    this.notify(project);
  }

  private finalizeRun(project: Project, run: Run): void {
    const success = run.tasks.filter((task) => task.status === 'success').length;
    const failed = run.tasks.filter((task) => task.status === 'failed').length;
    if (failed === 0 && success === run.tasks.length) run.status = 'success';
    else if (success > 0 && failed > 0) run.status = 'partial_failure';
    else run.status = 'failed';
    run.finishedAt = this.now();
    this.touch(project, false);
    this.notify(project);
  }

  retryTask(projectId: string, runId: string, taskId: string): ProjectView {
    const project = this.getProject(projectId);
    const run = project.currentRun;
    if (!run || run.id !== runId) throw new AppError(404, 'RUN_NOT_FOUND', '这一轮运行结果已不存在。');
    if (run.status === 'running') {
      throw new AppError(409, 'RUN_ACTIVE', '本轮仍在运行，请等待其他片段结束后再重试失败片段。');
    }
    if (isRunStale(project)) {
      throw new AppError(409, 'RUN_STALE', '配置已变更，当前结果已过期。请重新运行，而不是重试旧片段。');
    }
    const task = run.tasks.find((item) => item.id === taskId);
    if (!task) throw new AppError(404, 'TASK_NOT_FOUND', '找不到要重试的片段任务。');
    if (task.status !== 'failed') {
      throw new AppError(409, 'TASK_NOT_FAILED', '只有失败的片段可以重试；已成功的片段不会重跑。');
    }
    safeRemove(this.taskDir(project, run, task));
    task.status = 'queued';
    task.stage = 'queued';
    task.stageLabel = '排队中';
    task.progress = null;
    task.error = null;
    task.artifacts = [];
    run.status = 'running';
    run.finishedAt = null;
    this.touch(project, false);
    const view = this.snapshotUnsafe(project);
    this.notify(project);
    queueMicrotask(() => {
      if (this.projects.get(project.id) === project && project.currentRun === run) this.pump(project);
    });
    return view;
  }

  sweep(nowMs = Date.now()): number {
    let removed = 0;
    for (const [id, project] of [...this.projects.entries()]) {
      if (project.currentRun?.status === 'running') continue;
      if (nowMs - project.lastAccessedAt <= this.ttlMs) continue;
      safeRemove(project.dir);
      this.listeners.delete(id);
      this.projects.delete(id);
      removed += 1;
    }
    return removed;
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.listeners.clear();
  }
}
