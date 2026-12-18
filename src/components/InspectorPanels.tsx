import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CircleAlert,
  CircleCheck,
  Download,
  FileAudio,
  FileVideo,
  History,
  LockKeyhole,
  PackageCheck,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import {
  AUDIO_FORMAT_OPTIONS,
  AUDIO_MODE_OPTIONS,
  BITRATE_OPTIONS,
  CONTAINER_OPTIONS,
  NODE_NAMES,
  RESOLUTION_OPTIONS,
  audioFormatMeta,
  estimateOutputDimensions,
  formatOutputMeta,
} from '../../shared/pipeline';
import { formatBytes, formatCodec, formatFps, formatTimecode } from '../../shared/format';
import type { AudioConfig, AudioFormat, OutputConfig, PipelineNodeKey, RunView, TaskView } from '../../shared/types';
import { useApp } from '../store';
import { NodeGlyph, ProgressBar, Spinner, StatusGlyph, StatusPill } from './Ui';

interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

function RadioCards<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
  disabled,
  testIdPrefix,
  columns = 2,
}: {
  name: string;
  label: string;
  value: T;
  options: Array<ChoiceOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  testIdPrefix: string;
  columns?: 1 | 2;
}) {
  return (
    <div className={`choice-grid ${columns === 1 ? 'choice-grid--cols-1' : ''}`} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label
          key={option.value}
          className={`choice-card ${value === option.value ? 'is-selected' : ''} ${disabled ? 'is-disabled' : ''}`}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
            data-testid={`${testIdPrefix}-${option.value}`}
          />
          <span className="choice-card__radio" aria-hidden="true" />
          <span className="choice-card__copy">
            <strong>{option.label}</strong>
            {option.hint ? <small>{option.hint}</small> : null}
          </span>
        </label>
      ))}
    </div>
  );
}

function ConfigLockNote() {
  return (
    <div className="lock-note">
      <LockKeyhole size={14} aria-hidden="true" />
      <span>运行进行中，节点与全部参数已锁定。等待本轮结束后再修改。</span>
    </div>
  );
}

function ValidationLines({ node, segmentIds = false }: { node: PipelineNodeKey; segmentIds?: boolean }) {
  const project = useApp((state) => state.project);
  const setDockTab = useApp((state) => state.setDockTab);
  const setSelectedSegmentId = useApp((state) => state.setSelectedSegmentId);
  if (!project) return null;
  const errors = project.validationErrors.filter((error) => error.node === node);
  if (errors.length === 0) return null;
  return (
    <div className="validation-box" role="alert">
      <div className="validation-box__title">
        <CircleAlert size={14} aria-hidden="true" />
        <strong>{errors.length} 项需要修正</strong>
      </div>
      <ul>
        {errors.slice(0, segmentIds ? 12 : 5).map((error, index) => (
          <li key={`${error.code}-${error.segmentId ?? index}`}>
            {segmentIds && error.segmentId ? (
              <button
                type="button"
                className="validation-link"
                onClick={() => {
                  setSelectedSegmentId(error.segmentId ?? null);
                  setDockTab('timeline');
                }}
              >
                {error.message}
              </button>
            ) : (
              <span>{error.message}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ParsePanel() {
  const project = useApp((state) => state.project);
  const selectNode = useApp((state) => state.selectNode);
  if (!project) return null;
  const asset = project.asset;
  if (!asset) {
    return (
      <div className="panel">
        <div className="panel-empty">
          <span className="panel-empty__icon"><NodeGlyph nodeKey="parse" size={22} /></span>
          <h3>等待素材</h3>
          <p>导入本地视频后会自动用 ffprobe 解析真实元数据，并生成可精确跳转的预览与缩略图；不会占用主「运行」按钮。</p>
        </div>
      </div>
    );
  }
  const m = asset.metadata;
  const rotationNote = m.rotation ? `源 ${m.sourceWidth}×${m.sourceHeight} · 旋转 ${m.rotation}°` : '未应用旋转信息';
  const audioNote = m.hasAudio ? `${formatCodec(m.audioCodec)} · 有音轨` : '无音轨';
  return (
    <div className="panel parse-panel">
      <div className="parse-hero">
        <div className="parse-hero__thumb" style={{ backgroundImage: `url(${asset.thumbnailUrls[0]})` }} aria-hidden="true" />
        <div>
          <strong title={asset.originalName}>{asset.originalName}</strong>
          <span>{asset.sourceType === 'upload' ? '本地文件' : '网页直链'} · {formatBytes(asset.size)}</span>
        </div>
      </div>

      <div className="meta-grid">
        <div><span>时长</span><strong>{m.duration.toFixed(2)} 秒</strong></div>
        <div><span>帧率</span><strong>{formatFps(m.fps)} fps</strong></div>
        <div><span>显示分辨率</span><strong>{m.width}×{m.height}</strong><small>{rotationNote}</small></div>
        <div><span>视频编码</span><strong>{formatCodec(m.videoCodec)}</strong><small>{m.pixelFormat ?? '像素格式未知'}</small></div>
        <div><span>音轨</span><strong>{m.hasAudio ? formatCodec(m.audioCodec) : '无音轨'}</strong><small>{audioNote}</small></div>
        <div><span>容器</span><strong>{m.container}</strong><small>{asset.previewKind === 'original' ? '原始 MP4 直接预览' : '已生成 H.264/AAC 预览代理'}</small></div>
      </div>

      <div className="info-block">
        <ShieldCheck size={15} aria-hidden="true" />
        <p>
          预览与 {asset.thumbnailUrls.length} 张时间轴缩略图均来自真实素材帧。旋转信息已计入显示分辨率；导出时会自动应用旋转并输出偶数尺寸。
        </p>
      </div>

      <button type="button" className="button button--soft button--full" onClick={() => selectNode('mark')}>
        去标记片段
        <ArrowRight size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export function MarkPanel() {
  const project = useApp((state) => state.project);
  const updateSettings = useApp((state) => state.updateSettings);
  const setSelectedSegmentId = useApp((state) => state.setSelectedSegmentId);
  const setDockTab = useApp((state) => state.setDockTab);
  const pushToast = useApp((state) => state.pushToast);
  const [minDraft, setMinDraft] = useState(String(project?.settings.minSegmentDuration ?? 0.5));
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setMinDraft(String(project?.settings.minSegmentDuration ?? 0.5));
    setLocalError(null);
  }, [project?.settings.minSegmentDuration]);

  if (!project) return null;
  const locked = project.currentRun?.status === 'running';
  const totalDuration = project.segments.reduce((sum, segment) => sum + Math.max(0, segment.end - segment.start), 0);
  const markErrors = project.validationErrors.filter((error) => error.node === 'mark');

  const commitMin = async () => {
    const parsed = Number(minDraft);
    if (minDraft.trim() === '' || !Number.isFinite(parsed) || parsed < 0.1 || parsed > 30) {
      setLocalError('最小时长需在 0.1–30 秒之间。');
      setMinDraft(String(project.settings.minSegmentDuration));
      return;
    }
    if (Math.abs(parsed - project.settings.minSegmentDuration) < 0.0005) {
      setMinDraft(String(project.settings.minSegmentDuration));
      return;
    }
    try {
      await updateSettings({ minSegmentDuration: Math.round(parsed * 1000) / 1000 });
      setLocalError(null);
    } catch {
      setMinDraft(String(project.settings.minSegmentDuration));
    }
  };

  const changeConcurrency = async (value: string) => {
    try {
      await updateSettings({ concurrency: Number(value) });
    } catch {
      // 错误已由 store 提示，select 保持服务端返回值
    }
  };

  return (
    <div className="panel mark-panel">
      {locked ? <ConfigLockNote /> : null}

      <div className="stat-strip">
        <div>
          <strong>{project.segments.length}<small> / {project.limits.maxSegments}</small></strong>
          <span>片段数量</span>
        </div>
        <div>
          <strong>{totalDuration.toFixed(1)}<small> s</small></strong>
          <span>区间合计</span>
        </div>
        <div>
          <strong>{project.settings.concurrency}</strong>
          <span>并发上限</span>
        </div>
      </div>

      <ValidationLines node="mark" segmentIds />

      <div className="panel-section">
        <div className="panel-section__heading">
          <span className="micro-label">BATCH SETTINGS</span>
          <h3>运行设置</h3>
        </div>
        <div className="field-grid">
          <label className="field">
            <span>最小时长</span>
            <span className="number-input-wrap">
              <input
                type="number"
                min={0.1}
                max={30}
                step={0.1}
                value={minDraft}
                disabled={locked}
                aria-label="最小时长（秒）"
                data-testid="min-duration-input"
                onChange={(event) => setMinDraft(event.target.value)}
                onBlur={() => void commitMin()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                  if (event.key === 'Escape') {
                    setMinDraft(String(project.settings.minSegmentDuration));
                    (event.target as HTMLInputElement).blur();
                  }
                }}
              />
              <i>秒</i>
            </span>
          </label>
          <label className="field">
            <span>并发数</span>
            <select
              value={project.settings.concurrency}
              disabled={locked}
              aria-label="并发数"
              data-testid="concurrency-select"
              onChange={(event) => void changeConcurrency(event.target.value)}
            >
              <option value={1}>1（逐个处理）</option>
              <option value={2}>2（默认）</option>
              <option value={3}>3</option>
              <option value={4}>4</option>
            </select>
          </label>
        </div>
        {localError ? <p className="field-error" role="alert">{localError}</p> : null}
        <p className="field-note">
          区间必须满足 0 ≤ 入点 &lt; 出点 ≤ 视频时长，彼此不重叠，且不短于最小时长。超出并发的片段按时间轴顺序排队。
        </p>
      </div>

      {project.asset ? (
        <button
          type="button"
          className="button button--soft button--full"
          onClick={() => setDockTab('timeline')}
        >
          打开时间轴编辑
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      ) : (
        <div className="info-block">
          <CircleAlert size={15} aria-hidden="true" />
          <p>还没有素材。请先在「素材导入」中导入本地视频，再到画布下方时间轴标记区间。</p>
        </div>
      )}

      {project.segments.length > 0 && markErrors.length === 0 ? (
        <div className="ok-line">
          <CircleCheck size={14} aria-hidden="true" />
          所有区间通过基础校验。点击顶部「运行」后，每个区间成为一个独立任务。
        </div>
      ) : null}
    </div>
  );
}

export function OutputPanel() {
  const project = useApp((state) => state.project);
  const updateOutput = useApp((state) => state.updateOutput);
  const removeNode = useApp((state) => state.removeNode);
  const removeBusy = useApp((state) => state.removingNode === 'output');
  if (!project) return null;
  const config = project.nodes.output;
  if (!config) return null;
  const locked = project.currentRun?.status === 'running';
  const skipped = project.nodes.audio?.mode === 'only';
  const asset = project.asset;
  const estimate = asset ? estimateOutputDimensions(asset.metadata.width, asset.metadata.height, config.resolution) : null;
  const shortSide = asset ? Math.min(asset.metadata.width, asset.metadata.height) : null;
  const noUpscale =
    asset && config.resolution !== 'source' && shortSide !== null && shortSide <= Number(config.resolution.replace('p', ''))
      ? `源片短边只有 ${shortSide}px，小于目标；保持源尺寸，不放大。`
      : '按短边目标等比缩小，保持宽高比，宽高取偶数；不裁剪、不加黑边。';

  const change = (patch: Partial<OutputConfig>) => {
    if (locked) return;
    void updateOutput(patch).catch(() => undefined);
  };

  return (
    <div className="panel output-panel">
      {locked ? <ConfigLockNote /> : null}
      {skipped ? (
        <div className="inline-alert inline-alert--warning" role="status">
          <CircleAlert size={16} aria-hidden="true" />
          <div className="inline-alert__copy">
            <strong>本次仅输出音频</strong>
            <p>「输出规格」会保留在画布上，但标记为「已跳过：本次只输出音频」。下面的参数不会生效。</p>
          </div>
        </div>
      ) : null}
      <ValidationLines node="output" />

      <div className="panel-section">
        <div className="panel-section__heading">
          <span className="micro-label">RESOLUTION</span>
          <h3>分辨率</h3>
        </div>
        <RadioCards
          name="output-resolution"
          label="整批分辨率"
          value={config.resolution}
          options={RESOLUTION_OPTIONS}
          onChange={(value) => change({ resolution: value })}
          disabled={locked}
          testIdPrefix="output-resolution"
        />
      </div>

      <div className="estimate-card">
        <div>
          <span className="micro-label">TARGET SIZE</span>
          <strong>{estimate ? `${estimate.width} × ${estimate.height}` : '导入素材后计算'}</strong>
        </div>
        <span className="estimate-card__tag">{asset ? `源 ${asset.metadata.width}×${asset.metadata.height}` : '等待源片'}</span>
        <p>{noUpscale}</p>
      </div>

      <div className="panel-section">
        <div className="panel-section__heading">
          <span className="micro-label">VIDEO BITRATE</span>
          <h3>视频码率 <em>近似目标</em></h3>
        </div>
        <RadioCards
          name="output-bitrate"
          label="整批视频码率"
          value={config.bitrate}
          options={BITRATE_OPTIONS}
          onChange={(value) => change({ bitrate: value })}
          disabled={locked}
          testIdPrefix="output-bitrate"
        />
        <p className="field-note">码率是目标值，不是对文件大小的保证；实际大小随画面复杂度合理浮动。「自动」使用合理质量档，不设固定码率。</p>
      </div>

      <div className="panel-section">
        <div className="panel-section__heading">
          <span className="micro-label">CONTAINER &amp; CODECS</span>
          <h3>容器与编码</h3>
        </div>
        <RadioCards
          name="output-container"
          label="整批容器与编码"
          value={config.container}
          options={CONTAINER_OPTIONS.map((option) => ({ value: option.value, label: option.label, hint: option.codecLine }))}
          onChange={(value) => change({ container: value })}
          disabled={locked}
          testIdPrefix="output-container"
          columns={1}
        />
        <p className="field-note">帧率保持源帧率；有旋转元数据的素材会按显示方向处理并清除旋转标记。无音轨素材会输出无音轨视频。</p>
      </div>

      <div className="info-block">
        <ShieldCheck size={15} aria-hidden="true" />
        <p>这些设置整批作用于全部片段，不支持给某个片段单独配置或覆盖。节点移除后，相邻节点会自动重连，回到默认规格。</p>
      </div>

      <div className="panel-footer">
        <span className="panel-footer__summary">{formatOutputMeta(config)}</span>
        <button
          type="button"
          className="danger-link"
          disabled={locked || removeBusy}
          title={locked ? '运行中已锁定' : '移除输出规格节点'}
          onClick={() => void removeNode('output')}
          data-testid="remove-node-output"
        >
          {removeBusy ? <Spinner size={13} /> : <Trash2 size={13} aria-hidden="true" />}
          移除节点
        </button>
      </div>
    </div>
  );
}

export function AudioPanel() {
  const project = useApp((state) => state.project);
  const updateAudio = useApp((state) => state.updateAudio);
  const removeNode = useApp((state) => state.removeNode);
  const removeBusy = useApp((state) => state.removingNode === 'audio');
  if (!project) return null;
  const config = project.nodes.audio;
  if (!config) return null;
  const locked = project.currentRun?.status === 'running';
  const asset = project.asset;
  const noAudio = Boolean(asset && !asset.metadata.hasAudio);
  const format = audioFormatMeta(config.format);

  const change = (patch: Partial<AudioConfig>) => {
    if (locked) return;
    void updateAudio(patch).catch(() => undefined);
  };

  return (
    <div className="panel audio-panel">
      {locked ? <ConfigLockNote /> : null}
      <ValidationLines node="audio" />

      {noAudio ? (
        <div className="inline-alert inline-alert--error" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <div className="inline-alert__copy">
            <strong>源素材没有音轨</strong>
            <p>无法创建必然失败的任务。请移除「提取音频」节点，或更换带音轨的素材后再运行。</p>
          </div>
        </div>
      ) : null}

      <div className="panel-section">
        <div className="panel-section__heading">
          <span className="micro-label">OUTPUT MODE</span>
          <h3>提取模式</h3>
        </div>
        <RadioCards
          name="audio-mode"
          label="音频提取模式"
          value={config.mode}
          options={AUDIO_MODE_OPTIONS}
          onChange={(value) => change({ mode: value })}
          disabled={locked}
          testIdPrefix="audio-mode"
          columns={1}
        />
        <div className="info-block info-block--tight">
          <PackageCheck size={15} aria-hidden="true" />
          <p>
            {config.mode === 'only'
              ? '最终只交付音频，不生成任何视频；「输出规格」保留在画布上并标为「已跳过：本次只输出音频」。'
              : '每个片段同时产出一个视频和一个音频。两者都校验通过才算该片段成功；任一失败，整个片段失败，不展示半成品。'}
          </p>
        </div>
      </div>

      <div className="panel-section">
        <div className="panel-section__heading">
          <span className="micro-label">AUDIO FORMAT</span>
          <h3>音频格式</h3>
        </div>
        <RadioCards
          name="audio-format"
          label="音频格式"
          value={config.format}
          options={AUDIO_FORMAT_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
            hint: option.value === 'wav' ? '无损未压缩，适合二次编辑' : option.value === 'm4a' ? 'AAC 192 kbps · .m4a' : 'MP3 192 kbps · .mp3',
          }))}
          onChange={(value) => change({ format: value as AudioFormat })}
          disabled={locked}
          testIdPrefix="audio-format"
          columns={1}
        />
        <p className="field-note">
          音频直接从原始素材的对应区间提取，不复用视频编码结果。当前格式：{format.label}。
        </p>
      </div>

      <div className="info-block">
        <ShieldCheck size={15} aria-hidden="true" />
        <p>配置整批作用于所有片段，不支持单片覆盖。移除节点后会回到「不提取音频」，相邻节点自动重连。</p>
      </div>

      <div className="panel-footer">
        <span className="panel-footer__summary">{config.mode === 'only' ? '仅音频' : '视频 + 音频'} · {format.label}</span>
        <button
          type="button"
          className="danger-link"
          disabled={locked || removeBusy}
          title={locked ? '运行中已锁定' : '移除提取音频节点'}
          onClick={() => void removeNode('audio')}
          data-testid="remove-node-audio"
        >
          {removeBusy ? <Spinner size={13} /> : <Trash2 size={13} aria-hidden="true" />}
          移除节点
        </button>
      </div>
    </div>
  );
}

function RunTaskLine({ task, run, inspector = true }: { task: TaskView; run: RunView; inspector?: boolean }) {
  const retryTask = useApp((state) => state.retryTask);
  const retryingTaskId = useApp((state) => state.retryingTaskId);
  const status = task.status === 'processing' ? 'running' : task.status === 'success' ? 'success' : task.status === 'failed' ? 'failed' : 'queued';
  const label = task.status === 'processing' ? '处理中' : task.status === 'success' ? '成功' : task.status === 'failed' ? '失败' : '排队中';
  const size = task.artifacts.reduce((sum, artifact) => sum + artifact.size, 0);
  return (
    <div className={`run-task-line run-task-line--${task.status}`} data-testid="inspector-task" data-task-status={task.status}>
      <div className="run-task-line__head">
        <span className="run-task-line__order">{String(task.order).padStart(2, '0')}</span>
        <strong title={task.segmentName}>{task.segmentName}</strong>
        <StatusPill status={status} label={label} compact />
      </div>
      {task.status === 'processing' ? (
        <div className="run-task-line__progress">
          <span>{task.stageLabel} · {task.progress == null ? '计算中' : `${task.progress}%`}</span>
          <ProgressBar value={task.progress} indeterminate={task.progress == null} label={`${task.segmentName} 进度`} />
        </div>
      ) : null}
      {task.status === 'queued' ? <p className="run-task-line__note">等待按时间轴顺序进入队列。</p> : null}
      {task.status === 'failed' && task.error ? (
        <div className="run-task-line__failure">
          <p><strong>{task.error.stageLabel}阶段失败</strong></p>
          <p>{task.error.message}</p>
          <button
            type="button"
            className="button button--retry button--compact"
            disabled={run.status === 'running' || Boolean(retryingTaskId)}
            title={run.status === 'running' ? '等其他片段结束后再重试' : '只重跑这个失败片段'}
            onClick={() => void retryTask(task.id)}
            data-testid="inspector-retry-task"
          >
            {retryingTaskId === task.id ? <Spinner size={13} /> : <RefreshCw size={13} aria-hidden="true" />}
            重试
          </button>
        </div>
      ) : null}
      {task.status === 'success' ? (
        <div className="run-task-line__artifacts">
          {task.artifacts.map((artifact) => (
            <div className="run-artifact-line" key={artifact.id}>
              {artifact.kind === 'video' ? <FileVideo size={13} aria-hidden="true" /> : <FileAudio size={13} aria-hidden="true" />}
              <span title={artifact.filename}>{artifact.filename}</span>
              <em>{artifact.format.toUpperCase()} · {formatBytes(artifact.size)}</em>
              <a href={artifact.downloadUrl} download={artifact.filename} aria-label={`下载 ${artifact.filename}`}>
                <Download size={13} aria-hidden="true" />
                下载
              </a>
            </div>
          ))}
          {inspector ? <span className="run-task-line__sum">共 {task.artifacts.length} 个产物 · {formatBytes(size)} · ffprobe 已校验</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export function ExportPanel() {
  const project = useApp((state) => state.project);
  const setDockTab = useApp((state) => state.setDockTab);
  if (!project) return null;
  const run = project.currentRun;
  const errors = project.validationErrors;

  if (!run) {
    return (
      <div className="panel export-panel">
        <div className="panel-section">
          <div className="panel-section__heading">
            <span className="micro-label">PRE-FLIGHT</span>
            <h3>运行前检查</h3>
          </div>
          <div className="preflight-list">
            {project.nodeViews.filter((node) => node.key !== 'export').map((node) => (
              <div className={`preflight-row preflight-row--${node.status}`} key={node.key}>
                <span className="preflight-icon"><NodeGlyph nodeKey={node.key} size={15} /></span>
                <div>
                  <strong>{node.name}</strong>
                  <span>{node.summary}</span>
                </div>
                <StatusGlyph status={node.status} size={15} />
              </div>
            ))}
          </div>
        </div>

        {errors.length > 0 ? (
          <div className="validation-box" role="alert">
            <div className="validation-box__title">
              <CircleAlert size={14} aria-hidden="true" />
              <strong>还不能运行 · {errors.length} 项待修正</strong>
            </div>
            <ul>
              {errors.slice(0, 6).map((error, index) => (
                <li key={`${error.code}-${index}`}><span><b>{NODE_NAMES[error.node]}</b>：{error.message}</span></li>
              ))}
            </ul>
            {errors.length > 6 ? <p className="validation-box__more">以及另外 {errors.length - 6} 项，修正后会自动更新。</p> : null}
          </div>
        ) : (
          <div className="ready-card">
            <span className="ready-card__icon"><CircleCheck size={20} aria-hidden="true" /></span>
            <div>
              <strong>配置就绪</strong>
              <p>
                将创建 {project.segments.length} 个独立片段任务，按时间轴顺序入队，默认最多 {project.settings.concurrency} 个并发。
              </p>
            </div>
          </div>
        )}

        <div className="info-block">
          <ShieldCheck size={15} aria-hidden="true" />
          <p>点击顶部「运行」后，每个任务都必须通过文件存在、非空与 ffprobe 可读性校验；校验失败按任务失败处理，不会出现在成功产物里。</p>
        </div>
        {project.asset ? (
          <button type="button" className="button button--soft button--full" onClick={() => setDockTab('delivery')}>
            查看交付台
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    );
  }

  if (run.stale) {
    const artifacts = run.tasks.reduce((sum, task) => sum + task.artifacts.length, 0);
    return (
      <div className="panel export-panel">
        <div className="stale-card" role="status">
          <span className="stale-card__icon"><History size={21} aria-hidden="true" /></span>
          <div>
            <span className="micro-label">STALE RESULT</span>
            <h3>配置已变更 · 结果已过期</h3>
            <p>上一次运行使用的素材、区间或节点参数已与当前配置不一致。旧产物不再参与当前交付，也不能用于 ZIP 或重试。</p>
          </div>
        </div>
        <div className="stat-strip stat-strip--run">
          <div><strong>{run.counts.success}</strong><span>旧成功片段</span></div>
          <div><strong>{run.counts.failed}</strong><span>旧失败片段</span></div>
          <div><strong>{artifacts}</strong><span>旧产物</span></div>
        </div>
        <div className="info-block info-block--warning">
          <TriangleAlert size={15} aria-hidden="true" />
          <p>重新运行会按当前配置创建新一轮结果，并替换旧一轮；旧结果不参与当前交付。</p>
        </div>
        <button type="button" className="button button--soft button--full" onClick={() => setDockTab('delivery')} data-testid="open-delivery">
          打开交付台查看上次结果
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }

  const summaryLabel =
    run.status === 'success'
      ? '全部完成'
      : run.status === 'partial_failure'
        ? '部分完成'
        : run.status === 'failed'
          ? '本轮失败'
          : '本轮运行中';
  const tone = run.status === 'success' ? 'success' : run.status === 'running' ? 'running' : run.status === 'partial_failure' ? 'partial_failure' : 'failed';
  const artifacts = run.tasks.reduce((sum, task) => sum + task.artifacts.length, 0);

  return (
    <div className="panel export-panel">
      <div className={`export-summary export-summary--${tone}`}>
        <div className="export-summary__top">
          <div>
            <span className="micro-label">ROUND {String(run.number).padStart(2, '0')}</span>
            <h3>{summaryLabel}</h3>
          </div>
          <StatusPill status={tone} label={summaryLabel} compact />
        </div>
        <div className="export-summary__counts">
          <span><b>{run.counts.success}</b> 成功</span>
          <span><b>{run.counts.failed}</b> 失败</span>
          <span><b>{run.counts.processing}</b> 处理中</span>
          <span><b>{run.counts.queued}</b> 排队</span>
        </div>
        {run.status === 'running' ? (
          <div className="export-summary__progress">
            <div><span>真实处理进度</span><strong>{run.progress ?? 0}%</strong></div>
            <ProgressBar value={run.progress} label="本轮真实处理进度" />
          </div>
        ) : null}
        {run.zipUrl ? (
          <a
            href={run.zipUrl}
            download={run.zipName ?? undefined}
            className="button button--zip button--full"
            data-testid="inspector-zip-download"
            data-partial={run.partial ? 'true' : 'false'}
          >
            <Download size={15} aria-hidden="true" />
            {run.partial ? '下载成功产物（部分完成）' : '下载全部成功产物'}
          </a>
        ) : null}
        {run.status === 'running' ? <p className="field-note">ZIP 会在本轮结束后生成；当前只展示真实产物。</p> : null}
        {run.status === 'failed' ? <p className="field-note">没有可用产物，因此不提供 ZIP。请重试失败片段，或修正后重新运行。</p> : null}
      </div>

      <div className="panel-section">
        <div className="panel-section__heading">
          <span className="micro-label">TASK DETAILS</span>
          <h3>片段任务 <em>{artifacts} 个已校验产物</em></h3>
        </div>
        <div className="run-task-list">
          {run.tasks.map((task) => (
            <RunTaskLine key={task.id} task={task} run={run} inspector />
          ))}
        </div>
      </div>

      <button type="button" className="button button--soft button--full" onClick={() => setDockTab('delivery')} data-testid="open-delivery">
        打开交付台预览与下载
        <ArrowRight size={14} aria-hidden="true" />
      </button>

      <div className="info-block">
        <ShieldCheck size={15} aria-hidden="true" />
        <p>以上状态来自服务端统一的任务状态机；进度由 FFmpeg 的实时输出换算，产物数量与文件均来自成功任务。</p>
      </div>
    </div>
  );
}
