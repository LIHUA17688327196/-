import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CircleAlert,
  Download,
  FileAudio,
  FileVideo,
  History,
  PackageCheck,
  RefreshCw,
  Scissors,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import { formatBytes, formatCodec, formatTimecode } from '../../shared/format';
import { ARTIFACT_FORMAT_LABELS } from '../../shared/pipeline';
import type { ArtifactView as Artifact, RunView, TaskView } from '../../shared/types';
import { useApp } from '../store';
import { ProgressBar, Spinner, StatusGlyph, StatusPill } from './Ui';
import { Timeline } from './Timeline';

function taskStatusOf(task: TaskView): 'queued' | 'running' | 'success' | 'failed' {
  if (task.status === 'processing') return 'running';
  return task.status;
}

function taskStatusLabel(task: TaskView): string {
  if (task.status === 'processing') return '处理中';
  if (task.status === 'queued') return '排队中';
  if (task.status === 'success') return '成功';
  return '失败';
}

function artifactCodecLine(artifact: Artifact): string {
  const parts: string[] = [];
  if (artifact.kind === 'video') {
    parts.push(formatCodec(artifact.videoCodec));
    if (artifact.audioCodec) parts.push(formatCodec(artifact.audioCodec));
    if (artifact.width && artifact.height) parts.push(`${artifact.width}×${artifact.height}`);
  } else if (artifact.audioCodec) {
    parts.push(formatCodec(artifact.audioCodec));
  }
  parts.push(`${artifact.duration.toFixed(2)} 秒`);
  parts.push(formatBytes(artifact.size));
  return parts.join(' · ');
}

function ArtifactRow({ artifact }: { artifact: Artifact }) {
  const isVideo = artifact.kind === 'video';
  return (
    <div className={`artifact-row artifact-row--${artifact.kind}`} data-testid="artifact-row" data-artifact-kind={artifact.kind}>
      <div className="artifact-preview">
        {isVideo ? (
          <video
            src={artifact.fileUrl}
            controls
            playsInline
            preload="metadata"
            aria-label={`视频预览：${artifact.filename}`}
          />
        ) : (
          <div className="artifact-audio">
            <span className="artifact-audio__icon" aria-hidden="true">
              <FileAudio size={22} />
            </span>
            <span className="artifact-audio__label">音频试听</span>
            <audio src={artifact.fileUrl} controls preload="metadata" aria-label={`音频试听：${artifact.filename}`} />
          </div>
        )}
      </div>
      <div className="artifact-info">
        <div className="artifact-title">
          {isVideo ? <FileVideo size={15} aria-hidden="true" /> : <FileAudio size={15} aria-hidden="true" />}
          <span title={artifact.filename}>{artifact.filename}</span>
        </div>
        <div className="artifact-meta">
          <span className={`format-chip format-chip--${artifact.format}`}>{ARTIFACT_FORMAT_LABELS[artifact.format]}</span>
          <span>{isVideo ? '视频' : '音频'}</span>
          <span aria-hidden="true">·</span>
          <span>{artifactCodecLine(artifact)}</span>
        </div>
        <div className="artifact-actions">
          <span className="artifact-verified">
            <ShieldCheck size={13} aria-hidden="true" />
            ffprobe 校验通过
          </span>
          <a
            className="artifact-download"
            href={artifact.downloadUrl}
            download={artifact.filename}
            data-testid="artifact-download"
            aria-label={`下载 ${artifact.filename}`}
          >
            <Download size={14} aria-hidden="true" />
            <span>下载</span>
          </a>
        </div>
      </div>
    </div>
  );
}

function TaskGroup({
  task,
  run,
  allowRetry,
}: {
  task: TaskView;
  run: RunView;
  allowRetry: boolean;
}) {
  const retryingTaskId = useApp((state) => state.retryingTaskId);
  const retryTask = useApp((state) => state.retryTask);
  const status = taskStatusOf(task);
  const isRetrying = retryingTaskId === task.id;
  const retryDisabled = !allowRetry || run.status === 'running' || Boolean(retryingTaskId);
  const retryTitle =
    run.status === 'running'
      ? '本轮仍在运行，等所有片段结束后再重试失败片段'
      : !allowRetry
        ? '上次结果已过期，需要重新运行整轮'
        : '只重跑这个失败片段；已成功片段不会重跑';

  const ordinal = String(task.order).padStart(2, '0');
  return (
    <article className={`delivery-task delivery-task--${status}`} data-testid="task-group" data-task-status={task.status} data-task-order={task.order}>
      <header className="delivery-task__head">
        <span className={`task-order seg-tone-${(task.order - 1) % 5}`}>{ordinal}</span>
        <div className="delivery-task__title">
          <h3>{task.segmentName}</h3>
          <p>
            {formatTimecode(task.start)} → {formatTimecode(task.end)} · {task.duration.toFixed(2)} 秒 · 第 {task.attempts} 次尝试
          </p>
        </div>
        <StatusPill status={status} label={taskStatusLabel(task)} compact />
      </header>

      <div className="delivery-task__body">
        {task.status === 'queued' ? (
          <div className="task-line task-line--muted">
            <span className="little-dot" aria-hidden="true" />
            <span>排队中，将按时间轴顺序进入队列。</span>
          </div>
        ) : null}

        {task.status === 'processing' ? (
          <div className="task-progress">
            <div className="task-progress__top">
              <span className="task-stage">
                <Spinner size={13} />
                {task.stageLabel || '处理中'}
              </span>
              <span className="task-progress__value">
                {task.progress == null ? '进度计算中…' : `${Math.round(task.progress)}%`}
              </span>
            </div>
            <ProgressBar value={task.progress} indeterminate={task.progress == null} label={`${task.segmentName} 处理进度`} />
          </div>
        ) : null}

        {task.status === 'failed' && task.error ? (
          <div className="task-failure" role="alert">
            <span className="task-failure__icon" aria-hidden="true">
              <TriangleAlert size={17} />
            </span>
            <div className="task-failure__copy">
              <strong>{task.error.stageLabel}阶段失败</strong>
              <p>{task.error.message}</p>
              <span>这个片段没有可用产物；其他成功片段不受影响。</span>
            </div>
            <button
              type="button"
              className="button button--retry"
              onClick={() => void retryTask(task.id)}
              disabled={retryDisabled}
              title={retryTitle}
              data-testid="retry-task"
            >
              {isRetrying ? <Spinner size={14} /> : <RefreshCw size={14} aria-hidden="true" />}
              <span>{isRetrying ? '重试中' : '重试'}</span>
            </button>
          </div>
        ) : null}

        {task.status === 'success' && task.artifacts.length > 0 ? (
          <div className="artifact-list">
            {task.artifacts.map((artifact) => (
              <ArtifactRow key={artifact.id} artifact={artifact} />
            ))}
          </div>
        ) : null}

        {task.status !== 'success' ? (
          <div className="task-plan">
            <span>计划产物</span>
            {task.outputs.map((item) => (
              <em key={`${item.kind}-${item.format}`}>
                {item.kind === 'video' ? '视频' : '音频'} {item.format.toUpperCase()}
              </em>
            ))}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function DeliveryBody() {
  const project = useApp((state) => state.project);
  const setDockTab = useApp((state) => state.setDockTab);
  const [showStaleResults, setShowStaleResults] = useState(false);
  const run = project?.currentRun ?? null;

  useEffect(() => {
    setShowStaleResults(false);
  }, [run?.id, run?.stale]);

  if (!project) return null;

  if (!run) {
    return (
      <div className="dock-empty dock-empty--delivery">
        <span className="dock-empty__icon" aria-hidden="true">
          <PackageCheck size={26} />
        </span>
        <h3>还没有运行结果</h3>
        <p>标记好片段、按需添加节点后，点击顶部「运行」。每个片段会成为一个独立任务，成功产物会按片段出现在这里。</p>
        {project.segments.length > 0 ? (
          <button type="button" className="button button--ghost" onClick={() => setDockTab('timeline')}>
            <ArrowLeft size={14} aria-hidden="true" />
            返回时间轴
          </button>
        ) : null}
      </div>
    );
  }

  const counts = run.counts;
  const totalArtifacts = run.tasks.reduce((sum, task) => sum + task.artifacts.length, 0);
  const finished = run.status !== 'running';

  if (run.stale) {
    return (
      <div className="delivery delivery--stale">
        <div className="stale-banner" role="status">
          <span className="stale-banner__icon" aria-hidden="true">
            <History size={24} />
          </span>
          <div className="stale-banner__copy">
            <span className="micro-label">LAST RUN · STALE</span>
            <h3>上次结果已过期</h3>
            <p>
              你修改了素材、区间或节点参数。上一轮运行的产物不再代表当前配置，也不会参与主导出或 ZIP；
              重新运行后会生成全新一轮结果。
            </p>
            <div className="stale-banner__meta">
              <StatusPill status="stale" label="已过期" compact />
              <span>
                第 {String(run.number).padStart(2, '0')} 轮 · {counts.success} 成功 / {counts.failed} 失败 · {totalArtifacts} 个旧产物
              </span>
            </div>
          </div>
          <button
            type="button"
            className="button button--ghost"
            aria-expanded={showStaleResults}
            aria-controls="stale-results-panel"
            onClick={() => setShowStaleResults((value) => !value)}
            data-testid="toggle-stale-results"
          >
            {showStaleResults ? '收起上次结果' : '查看上次结果（已过期）'}
          </button>
        </div>
        {showStaleResults ? (
          <section id="stale-results-panel" className="stale-results" aria-label="上次结果（已过期）">
            <div className="stale-results__head">
              <History size={15} aria-hidden="true" />
              <strong>上次结果（已过期）</strong>
              <span>仅保留查看与单文件下载，不可生成 ZIP，也不计入当前交付。</span>
            </div>
            <div className="task-list">
              {run.tasks.map((task) => (
                <TaskGroup key={task.id} task={task} run={run} allowRetry={false} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    );
  }

  const summaryTone =
    run.status === 'success'
      ? 'success'
      : run.status === 'partial_failure'
        ? 'partial'
        : run.status === 'failed'
          ? 'failed'
          : 'running';
  const summaryTitle =
    run.status === 'success'
      ? '全部完成'
      : run.status === 'partial_failure'
        ? '部分完成'
        : run.status === 'failed'
          ? '本轮失败'
          : '本轮运行中';
  const summaryHint =
    run.status === 'success'
      ? `全部 ${counts.success} 个片段通过校验，交付 ${totalArtifacts} 个文件。`
      : run.status === 'partial_failure'
        ? `${counts.success} 个片段成功、${counts.failed} 个失败。ZIP 只包含成功产物，并标注「部分完成」。`
        : run.status === 'failed'
          ? `${counts.failed} 个片段全部失败。查看下方失败阶段与原因，然后按片段重试。`
          : `${counts.processing} 个处理中 · ${counts.queued} 个排队 · 并发上限 ${run.concurrency}。`;

  return (
    <div className="delivery">
      <div className={`delivery-summary delivery-summary--${summaryTone}`}>
        <div className="delivery-summary__main">
          <span className="delivery-round">ROUND {String(run.number).padStart(2, '0')}</span>
          <div className="delivery-summary__title">
            <StatusGlyph status={run.status === 'partial_failure' ? 'partial_failure' : run.status} size={19} />
            <h3>{summaryTitle}</h3>
            {run.status === 'partial_failure' ? <span className="partial-tag">部分完成</span> : null}
            {run.status === 'running' ? <span className="live-tag">实时</span> : null}
          </div>
          <p>{summaryHint}</p>
          <div className="delivery-counts" aria-label="本轮任务统计">
            <span><i className="count-dot count-dot--success" />{counts.success} 成功</span>
            <span><i className="count-dot count-dot--processing" />{counts.processing} 处理中</span>
            <span><i className="count-dot count-dot--queued" />{counts.queued} 排队</span>
            <span><i className="count-dot count-dot--failed" />{counts.failed} 失败</span>
          </div>
        </div>
        <div className="delivery-summary__side">
          {run.status === 'running' ? (
            <div className="delivery-progress">
              <div>
                <span>真实处理进度</span>
                <strong>{run.progress ?? 0}%</strong>
              </div>
              <ProgressBar value={run.progress} label="本轮真实处理进度" />
            </div>
          ) : null}
          {run.zipUrl ? (
            <a
              className="button button--zip"
              href={run.zipUrl}
              download={run.zipName ?? undefined}
              data-testid="zip-download"
              data-partial={run.partial ? 'true' : 'false'}
            >
              <Download size={16} aria-hidden="true" />
              <span>{run.partial ? '下载成功产物（部分完成）' : '下载全部成功产物'}</span>
            </a>
          ) : null}
          {run.status === 'success' ? (
            <span className="delivery-verified">
              <ShieldCheck size={13} aria-hidden="true" /> 文件存在、非空、ffprobe 可读且流匹配
            </span>
          ) : null}
          {run.status === 'failed' ? (
            <span className="delivery-nozip">
              <CircleAlert size={13} aria-hidden="true" /> 没有成功产物，未生成 ZIP
            </span>
          ) : null}
        </div>
      </div>

      {finished ? (
        <div className="delivery-note">
          <span>最新一轮结果。每个产物均来自实际文件校验，不使用演示占位内容。</span>
          {run.partial ? <strong>部分完成</strong> : null}
        </div>
      ) : null}

      <div className="task-list">
        {run.tasks.map((task) => (
          <TaskGroup key={task.id} task={task} run={run} allowRetry={true} />
        ))}
      </div>
    </div>
  );
}

export function DeliveryDock() {
  const project = useApp((state) => state.project);
  const dockTab = useApp((state) => state.dockTab);
  const setDockTab = useApp((state) => state.setDockTab);
  if (!project || !project.asset) return null;

  const run = project.currentRun;
  const completedArtifacts = run ? run.tasks.reduce((sum, task) => sum + task.artifacts.length, 0) : 0;

  return (
    <section className="dock" aria-label="标记与交付工作台">
      <div className="dock__head">
        <div className="dock-tabs" role="tablist" aria-label="工作台视图">
          <button
            type="button"
            role="tab"
            id="dock-tab-timeline"
            aria-selected={dockTab === 'timeline'}
            aria-controls="dock-panel"
            className={`dock-tab ${dockTab === 'timeline' ? 'is-active' : ''}`}
            onClick={() => setDockTab('timeline')}
          >
            <Scissors size={15} aria-hidden="true" />
            <span>标记与时间轴</span>
          </button>
          <button
            type="button"
            role="tab"
            id="dock-tab-delivery"
            aria-selected={dockTab === 'delivery'}
            aria-controls="dock-panel"
            className={`dock-tab ${dockTab === 'delivery' ? 'is-active' : ''}`}
            onClick={() => setDockTab('delivery')}
            data-testid="tab-delivery"
          >
            <PackageCheck size={15} aria-hidden="true" />
            <span>交付台</span>
            {completedArtifacts > 0 ? <span className="dock-tab__badge">{completedArtifacts}</span> : null}
          </button>
        </div>
        <div className="dock__meta">
          <span>仅展示最新一轮</span>
          <i aria-hidden="true" />
          <span>本机临时目录 · 刷新不恢复</span>
        </div>
      </div>
      <div className="dock__body" id="dock-panel" role="tabpanel" aria-labelledby={dockTab === 'timeline' ? 'dock-tab-timeline' : 'dock-tab-delivery'}>
        {dockTab === 'timeline' ? <Timeline /> : <DeliveryBody />}
      </div>
    </section>
  );
}
