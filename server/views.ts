import {
  MAX_SEGMENTS,
  NODE_NAMES,
  NODE_STATUS_LABELS,
  audioFormatMeta,
  formatAudioConfig,
  formatOutputConfig,
  formatOutputMeta,
} from '../shared/pipeline.js';
import { formatBytes, formatCodec, formatFps } from '../shared/format.js';
import type {
  ArtifactView,
  AssetView,
  Capabilities,
  GraphEdgeView,
  GraphNodeView,
  GraphView,
  NodeStatus,
  NodeView,
  OverallView,
  PipelineNodeKey,
  ProjectView,
  RunCounts,
  RunView,
  TaskStage,
  TaskView,
  ValidationError,
} from '../shared/types.js';
import { buildZipFilename } from './naming.js';
import type { Run, StoredArtifact, Task } from './models.js';
import type { Project } from './models.js';
import { computeConfigSignature, validateProject } from './validation.js';

interface TaskAggregate extends RunCounts {
  done: number;
  artifactCount: number;
  videoArtifacts: number;
  audioArtifacts: number;
  totalBytes: number;
  progress: number | null;
}

export function computeRunCounts(run: Run): RunCounts {
  const counts: RunCounts = { total: run.tasks.length, queued: 0, processing: 0, success: 0, failed: 0 };
  for (const task of run.tasks) {
    if (task.status === 'queued') counts.queued += 1;
    else if (task.status === 'processing') counts.processing += 1;
    else if (task.status === 'success') counts.success += 1;
    else counts.failed += 1;
  }
  return counts;
}

export function computeRunProgress(run: Run): number | null {
  if (run.tasks.length === 0) return null;
  const total = run.tasks.reduce((sum, task) => sum + (task.progress ?? 0), 0);
  return Math.min(100, Math.max(0, Math.round(total / run.tasks.length)));
}

export function aggregateRun(run: Run): TaskAggregate {
  const counts = computeRunCounts(run);
  let artifactCount = 0;
  let videoArtifacts = 0;
  let audioArtifacts = 0;
  let totalBytes = 0;
  for (const task of run.tasks) {
    for (const artifact of task.artifacts) {
      artifactCount += 1;
      totalBytes += artifact.size;
      if (artifact.kind === 'video') videoArtifacts += 1;
      else audioArtifacts += 1;
    }
  }
  return {
    ...counts,
    done: counts.success + counts.failed,
    artifactCount,
    videoArtifacts,
    audioArtifacts,
    totalBytes,
    progress: run.status === 'running' ? computeRunProgress(run) : 100,
  };
}

export function isRunStale(project: Project): boolean {
  if (!project.currentRun) return false;
  return project.currentRun.configSignature !== computeConfigSignature(project);
}

function artifactView(projectId: string, runId: string, taskId: string, artifact: StoredArtifact): ArtifactView {
  const base = `/api/projects/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifact.id)}`;
  return {
    id: artifact.id,
    kind: artifact.kind,
    format: artifact.format,
    mimeType: artifact.mimeType,
    filename: artifact.filename,
    size: artifact.size,
    duration: artifact.duration,
    width: artifact.width,
    height: artifact.height,
    videoCodec: artifact.videoCodec,
    audioCodec: artifact.audioCodec,
    fileUrl: `${base}/file`,
    downloadUrl: `${base}/download`,
  };
}

export function serializeRun(project: Project, run: Run, stale: boolean): RunView {
  const counts = computeRunCounts(run);
  const progress = computeRunProgress(run);
  const canZip = !stale && run.status !== 'running' && counts.success > 0;
  const partial = counts.failed > 0;
  const tasks: TaskView[] = run.tasks.map((task: Task) => ({
    id: task.id,
    order: task.order,
    segmentId: task.segmentId,
    segmentName: task.segmentName,
    start: task.start,
    end: task.end,
    duration: task.duration,
    status: task.status,
    stage: task.stage,
    stageLabel: task.stageLabel,
    progress: task.progress,
    attempts: task.attempts,
    error: task.error ? { ...task.error } : null,
    artifacts: task.artifacts.map((artifact) => artifactView(project.id, run.id, task.id, artifact)),
    outputs: task.outputs.map((item) => ({ ...item })),
  }));
  return {
    id: run.id,
    number: run.number,
    status: run.status,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    stale,
    counts,
    progress,
    tasks,
    zipUrl: canZip ? `/api/projects/${encodeURIComponent(project.id)}/runs/${encodeURIComponent(run.id)}/zip` : null,
    zipName: buildZipFilename(run.config.sourceOriginalName, partial),
    partial,
    concurrency: run.config.concurrency,
  };
}

function aggregateStatus(agg: TaskAggregate): NodeStatus {
  if (agg.total === 0) return 'unconfigured';
  if (agg.queued === agg.total) return 'queued';
  if (agg.done < agg.total) return 'running';
  if (agg.failed === 0) return 'success';
  if (agg.success > 0) return 'partial_failure';
  return 'failed';
}

function aggregateSummary(agg: TaskAggregate): string {
  if (agg.total === 0) return '等待任务';
  if (agg.queued === agg.total) return `排队 ${agg.queued} 项`;
  if (agg.done < agg.total) {
    return agg.failed > 0
      ? `运行中 ${agg.done}/${agg.total} · ${agg.failed} 失败`
      : `运行中 ${agg.done}/${agg.total}`;
  }
  if (agg.failed === 0) return `完成 ${agg.total}/${agg.total}`;
  if (agg.success > 0) return `${agg.success} 成功 / ${agg.failed} 失败`;
  return `失败 ${agg.failed}/${agg.total}`;
}

/**
 * Stage-aware batch summary for a processing node. A downstream node that is
 * merely waiting for upstream stages is shown as queued (never with fake
 * progress); once any task reaches its own stage it becomes running with the
 * real aggregate FFmpeg progress.
 */
function nodeRunState(
  run: Run,
  agg: TaskAggregate,
  activeStage: TaskStage,
  waitingSummary: string,
): { status: NodeStatus; summary: string; progress: number | null } {
  if (agg.queued === agg.total) {
    return { status: 'queued', summary: `排队 ${agg.queued} 项`, progress: null };
  }
  const activeHere = run.tasks.some((task) => task.status === 'processing' && task.stage === activeStage);
  const stageRank: Record<TaskStage, number> = {
    queued: -1,
    prepare: 0,
    video: 1,
    audio: 2,
    verify: 3,
    done: 4,
    failed: 4,
  };
  // A task counts as having entered this node once its phase is at or past the
  // node's stage, or once the task is terminal (success or failure).
  const reachedHere = run.tasks.some(
    (task) =>
      task.status === 'success' ||
      task.status === 'failed' ||
      (task.status === 'processing' && stageRank[task.stage] >= stageRank[activeStage]),
  );
  if (run.status === 'running') {
    if (reachedHere || activeHere) {
      return {
        status: 'running',
        summary: aggregateSummary(agg),
        progress: activeHere ? agg.progress : null,
      };
    }
    return { status: 'queued', summary: waitingSummary, progress: null };
  }
  return { status: aggregateStatus(agg), summary: aggregateSummary(agg), progress: null };
}

function makeNode(
  key: PipelineNodeKey,
  status: NodeStatus,
  summary: string,
  meta: string,
  extra: Partial<Pick<NodeView, 'done' | 'total' | 'failed' | 'progress' | 'present'>> = {},
): NodeView {
  return {
    key,
    name: NODE_NAMES[key],
    present: extra.present ?? true,
    status,
    statusLabel: NODE_STATUS_LABELS[status],
    summary,
    meta,
    done: extra.done ?? 0,
    total: extra.total ?? 0,
    failed: extra.failed ?? 0,
    progress: extra.progress ?? null,
  };
}

function markNode(
  project: Project,
  errors: ValidationError[],
  run: Run | null,
  stale: boolean,
): NodeView {
  const asset = project.asset;
  const segmentCount = project.segments.length;
  const markedMeta = `${segmentCount} / ${MAX_SEGMENTS} 个区间`;
  if (!asset) return makeNode('mark', 'unconfigured', '等待素材导入', markedMeta);
  if (segmentCount === 0) return makeNode('mark', 'unconfigured', '至少标记一个片段', markedMeta, { total: 0 });

  const markErrors = errors.filter((error) => error.node === 'mark');
  const affectedSegments = new Set(markErrors.map((error) => error.segmentId).filter(Boolean));
  if (markErrors.length > 0) {
    const onlySettings = affectedSegments.size === 0;
    const summary = onlySettings ? '运行设置需要修正' : `${affectedSegments.size} 个区间需要修正`;
    return makeNode('mark', 'failed', summary, markedMeta, {
      failed: affectedSegments.size || markErrors.length,
      total: segmentCount,
    });
  }
  if (run && !stale) {
    return makeNode(
      'mark',
      'success',
      run.status === 'running' ? `${segmentCount} 个区间 · 本轮已锁定` : `${segmentCount} 个区间 · 本轮已使用`,
      markedMeta,
      { done: segmentCount, total: segmentCount },
    );
  }
  const totalDuration = project.segments.reduce((sum, segment) => sum + Math.max(0, segment.end - segment.start), 0);
  return makeNode('mark', 'ready', `${segmentCount} 个区间 · 合计 ${totalDuration.toFixed(1)} 秒`, markedMeta, {
    total: segmentCount,
  });
}

function outputNode(project: Project, errors: ValidationError[], run: Run | null, stale: boolean): NodeView {
  const config = project.nodes.output;
  if (!config) return makeNode('output', 'unconfigured', '尚未配置输出规格', '可选节点');
  if (project.nodes.audio?.mode === 'only') {
    return makeNode('output', 'skipped', '已跳过：本次只输出音频', '本次跳过');
  }
  const meta = formatOutputMeta(config);
  const outputErrors = errors.filter((error) => error.node === 'output');
  if (outputErrors.length > 0) {
    return makeNode('output', 'failed', outputErrors[0].message, meta);
  }
  if (run && stale) {
    return makeNode('output', 'stale', '已过期 · 配置或区间已变更', meta);
  }
  if (run) {
    const agg = aggregateRun(run);
    const state = nodeRunState(run, agg, 'video', '等待视频编码');
    return makeNode('output', state.status, state.summary, `视频产物 ${agg.videoArtifacts} 个`, {
      done: agg.done,
      total: agg.total,
      failed: agg.failed,
      progress: state.progress,
    });
  }
  return makeNode('output', 'ready', formatOutputConfig(config), `${config.container === 'mp4' ? 'H.264 / AAC' : 'VP9 / Opus'} · 整批统一`);
}

function audioNode(project: Project, errors: ValidationError[], run: Run | null, stale: boolean): NodeView {
  const config = project.nodes.audio;
  if (!config) return makeNode('audio', 'unconfigured', '尚未配置提取音频', '可选节点');
  const formatMeta = audioFormatMeta(config.format);
  const meta = config.mode === 'only' ? `仅音频 · ${formatMeta.label}` : `${formatMeta.label} · 每片段 1 个`;
  const audioErrors = errors.filter((error) => error.node === 'audio');
  if (audioErrors.length > 0) {
    return makeNode('audio', 'failed', audioErrors[0].message, meta);
  }
  if (run && stale) {
    return makeNode('audio', 'stale', '已过期 · 配置或区间已变更', meta);
  }
  if (run) {
    const agg = aggregateRun(run);
    const state = nodeRunState(run, agg, 'audio', '等待音频阶段');
    return makeNode('audio', state.status, state.summary, `音频产物 ${agg.audioArtifacts} 个 · ${formatMeta.label}`, {
      done: agg.done,
      total: agg.total,
      failed: agg.failed,
      progress: state.progress,
    });
  }
  return makeNode('audio', 'ready', formatAudioConfig(config), meta);
}

function exportNode(project: Project, errors: ValidationError[], run: Run | null, stale: boolean): NodeView {
  if (!run) {
    if (errors.length === 0) {
      return makeNode('export', 'ready', '等待运行后交付', '0 个产物');
    }
    if (!project.asset || project.segments.length === 0) {
      return makeNode('export', 'unconfigured', '等待配置完整', '0 个产物');
    }
    return makeNode('export', 'failed', `配置待修正 · ${errors.length} 项`, '0 个产物');
  }
  const agg = aggregateRun(run);
  if (stale) {
    return makeNode('export', 'stale', '已过期 · 需重新运行', `旧产物 ${agg.artifactCount} 个 · 不计入交付`, {
      done: agg.done,
      total: agg.total,
      failed: agg.failed,
    });
  }
  if (run.status === 'running') {
    if (agg.queued === agg.total) {
      return makeNode('export', 'queued', '排队等待产物', `${agg.artifactCount} 个产物已校验`, {
        done: agg.done,
        total: agg.total,
        failed: agg.failed,
        progress: null,
      });
    }
    const verifying = run.tasks.some((task) => task.status === 'processing' && (task.stage === 'verify' || task.stage === 'done'));
    if (verifying || agg.done > 0) {
      return makeNode('export', 'running', `运行中 ${agg.done}/${agg.total} · 已校验 ${agg.artifactCount} 个`, `${agg.artifactCount} 个产物已校验`, {
        done: agg.done,
        total: agg.total,
        failed: agg.failed,
        progress: verifying ? agg.progress : null,
      });
    }
    return makeNode('export', 'queued', '等待产物校验', `${agg.artifactCount} 个产物已校验`, {
      done: agg.done,
      total: agg.total,
      failed: agg.failed,
      progress: null,
    });
  }
  if (agg.failed === 0) {
    return makeNode('export', 'success', `全部完成 · ${agg.artifactCount} 个产物`, `${agg.artifactCount} 个产物 · ${formatBytes(agg.totalBytes)}`, {
      done: agg.done,
      total: agg.total,
    });
  }
  if (agg.success > 0) {
    return makeNode('export', 'partial_failure', `部分完成 · ${agg.success} 成功 / ${agg.failed} 失败`, `${agg.artifactCount} 个产物 · ${formatBytes(agg.totalBytes)}`, {
      done: agg.done,
      total: agg.total,
      failed: agg.failed,
    });
  }
  return makeNode('export', 'failed', '本次运行失败 · 无可用产物', '0 个产物', {
    done: agg.done,
    total: agg.total,
    failed: agg.failed,
  });
}

export function buildNodeViews(
  project: Project,
  errors: ValidationError[],
  run: Run | null,
  stale: boolean,
): NodeView[] {
  const asset = project.asset;
  const views: NodeView[] = [];

  views.push(
    asset
      ? makeNode(
          'import',
          'success',
          asset.sourceType === 'upload' ? '本地素材已导入' : '网页直链已解析',
          `${asset.sourceType === 'upload' ? '本地文件' : '网页链接'} · ${formatBytes(asset.size)}`,
          { done: 1, total: 1 },
        )
      : makeNode('import', 'unconfigured', '等待导入一段视频', '0 个素材'),
  );

  views.push(
    asset
      ? makeNode(
          'parse',
          'success',
          `${asset.metadata.width}×${asset.metadata.height} · ${formatFps(asset.metadata.fps)} fps · ${asset.metadata.hasAudio ? `${formatCodec(asset.metadata.audioCodec)} 音轨` : '无音轨'}`,
          '6 项元数据',
          { done: 1, total: 1 },
        )
      : makeNode('parse', 'unconfigured', '素材就绪后自动解析', '尚无元数据'),
  );

  views.push(markNode(project, errors, run, stale));
  if (project.nodes.output) views.push(outputNode(project, errors, run, stale));
  if (project.nodes.audio) views.push(audioNode(project, errors, run, stale));
  views.push(exportNode(project, errors, run, stale));
  return views;
}

export function buildGraphView(project: Project, run: Run | null, stale: boolean): GraphView {
  const present: PipelineNodeKey[] = ['import', 'parse', 'mark'];
  if (project.nodes.output) present.push('output');
  if (project.nodes.audio) present.push('audio');
  present.push('export');

  const nodes: GraphNodeView[] = present.map((id) => ({
    id,
    optional: id === 'output' || id === 'audio',
  }));

  const activeTargets = new Set<PipelineNodeKey>();
  if (run && run.status === 'running' && !stale) {
    for (const task of run.tasks) {
      if (task.status !== 'processing') continue;
      const stage: TaskStage = task.stage;
      if (stage === 'video') {
        if (project.nodes.output && project.nodes.audio?.mode !== 'only') activeTargets.add('output');
        else if (project.nodes.audio) activeTargets.add('audio');
        else activeTargets.add('export');
      } else if (stage === 'audio' && project.nodes.audio) {
        activeTargets.add('audio');
      } else if (stage === 'verify') {
        activeTargets.add('export');
      }
    }
  }

  const skipOutput = project.nodes.audio?.mode === 'only';
  const edges: GraphEdgeView[] = [];
  for (let index = 0; index < present.length - 1; index += 1) {
    const source = present[index];
    const target = present[index + 1];
    edges.push({
      id: `${source}->${target}`,
      source,
      target,
      active: activeTargets.has(target),
      skipped: Boolean(skipOutput && (source === 'output' || target === 'output')),
    });
  }
  return { nodes, edges };
}

export function buildOverall(
  project: Project,
  errors: ValidationError[],
  run: Run | null,
  stale: boolean,
): OverallView {
  if (run && run.status === 'running') {
    const counts = computeRunCounts(run);
    const done = counts.success + counts.failed;
    const progress = computeRunProgress(run);
    const hint =
      counts.failed > 0
        ? `${counts.failed} 个片段失败，其余片段继续处理；失败项可单独重试。`
        : `${counts.processing} 个处理中 · ${counts.queued} 个排队${run.config.concurrency ? ` · 并发 ${run.config.concurrency}` : ''}`;
    return {
      status: 'running',
      label: `运行中 ${done}/${counts.total}`,
      hint,
      canRun: false,
      runDisabledReason: '运行进行中，当前配置已锁定。完成或失败处理后可再次运行。',
      counts,
      progress,
      stale: false,
    };
  }

  const emptyCounts: RunCounts = { total: 0, queued: 0, processing: 0, success: 0, failed: 0 };
  if (errors.length > 0) {
    if (!project.asset) {
      return {
        status: 'unconfigured',
        label: '等待导入素材',
        hint: '在右侧导入本地视频开始；网页链接受网络与环境限制。',
        canRun: false,
        runDisabledReason: errors[0].message,
        counts: emptyCounts,
        progress: null,
        stale,
      };
    }
    if (project.segments.length === 0) {
      return {
        status: 'unconfigured',
        label: '待标记片段',
        hint: '在时间轴上标记区间，每个区间会成为一个独立任务。',
        canRun: false,
        runDisabledReason: errors[0].message,
        counts: emptyCounts,
        progress: null,
        stale,
      };
    }
    return {
      status: 'failed',
      label: '配置待修正',
      hint: `${errors.length} 项需要处理，修正后才能运行；未创建任何任务。`,
      canRun: false,
      runDisabledReason: errors[0].message,
      counts: run ? computeRunCounts(run) : emptyCounts,
      progress: null,
      stale,
    };
  }

  if (run && stale) {
    return {
      status: 'stale',
      label: '结果已过期',
      hint: '区间、素材或节点参数已变更。旧结果不再参与当前交付，重新运行即可生成新一轮。',
      canRun: true,
      runDisabledReason: null,
      counts: computeRunCounts(run),
      progress: 100,
      stale: true,
    };
  }

  if (run) {
    const counts = computeRunCounts(run);
    if (run.status === 'success') {
      return {
        status: 'success',
        label: '全部完成',
        hint: `${counts.success} 个片段全部通过校验，可预览并下载交付物。`,
        canRun: true,
        runDisabledReason: null,
        counts,
        progress: 100,
        stale: false,
      };
    }
    if (run.status === 'partial_failure') {
      return {
        status: 'partial_failure',
        label: '部分失败',
        hint: `${counts.success} 个成功、${counts.failed} 个失败。只重试失败片段，成功结果不会重跑。`,
        canRun: true,
        runDisabledReason: null,
        counts,
        progress: 100,
        stale: false,
      };
    }
    return {
      status: 'failed',
      label: '全部失败',
      hint: `${counts.failed} 个片段均失败。请打开「导出交付」查看失败阶段和原因，再重试失败片段。`,
      canRun: true,
      runDisabledReason: null,
      counts,
      progress: 100,
      stale: false,
    };
  }

  return {
    status: 'ready',
    label: '待运行',
    hint: `${project.segments.length} 个片段已就绪；点击「运行」创建 ${project.segments.length} 个独立任务。`,
    canRun: true,
    runDisabledReason: null,
    counts: emptyCounts,
    progress: null,
    stale: false,
  };
}

export function buildAssetView(projectId: string, asset: Project['asset']): AssetView | null {
  if (!asset) return null;
  const base = `/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(asset.id)}`;
  return {
    id: asset.id,
    originalName: asset.originalName,
    sourceType: asset.sourceType,
    sourceUrl: asset.sourceUrl,
    size: asset.size,
    createdAt: asset.createdAt,
    metadata: { ...asset.metadata },
    previewUrl: `${base}/preview`,
    thumbnailUrls: asset.thumbnailPaths.map((_, index) => `${base}/thumbs/${index}`),
    previewKind: asset.previewKind,
  };
}

export function serializeProject(project: Project, capabilities: Capabilities): ProjectView {
  const errors = validateProject(project);
  const run = project.currentRun;
  const stale = isRunStale(project);
  return {
    id: project.id,
    name: project.name,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    asset: buildAssetView(project.id, project.asset),
    segments: project.segments.map((segment) => ({ ...segment })),
    validationErrors: errors,
    nodes: {
      output: project.nodes.output ? { ...project.nodes.output } : null,
      audio: project.nodes.audio ? { ...project.nodes.audio } : null,
    },
    settings: { ...project.settings },
    graph: buildGraphView(project, run, stale),
    nodeViews: buildNodeViews(project, errors, run, stale),
    overall: buildOverall(project, errors, run, stale),
    currentRun: run ? serializeRun(project, run, stale) : null,
    limits: { maxSegments: MAX_SEGMENTS },
    capabilities,
  };
}
