import { useEffect, useRef, useState } from 'react';
import { HardDrive, LockKeyhole, Play, Scissors } from 'lucide-react';
import { useApp } from '../store';
import { ProgressBar, Spinner, StatusGlyph } from './Ui';

export function TopBar() {
  const project = useApp((state) => state.project);
  const startingRun = useApp((state) => state.startingRun);
  const uploading = useApp((state) => state.uploading);
  const urlImporting = useApp((state) => state.urlImporting);
  const run = useApp((state) => state.run);
  const renameProject = useApp((state) => state.renameProject);
  const [nameDraft, setNameDraft] = useState(project?.name ?? '');
  const cancelledRef = useRef(false);

  useEffect(() => {
    setNameDraft(project?.name ?? '');
  }, [project?.name]);

  if (!project) return <header className="topbar topbar--loading" aria-hidden="true" />;

  const overall = project.overall;
  const isRunning = overall.status === 'running';
  const importing = uploading || urlImporting;
  const disabled = !overall.canRun || startingRun || importing;
  const reason = importing
    ? '素材仍在导入或解析中，完成后再运行。'
    : (overall.runDisabledReason ?? (overall.canRun ? '创建新一轮运行' : '当前配置不可运行'));

  const commitName = async () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      setNameDraft(project.name);
      return;
    }
    const cleaned = nameDraft.trim();
    if (!cleaned || cleaned === project.name) {
      setNameDraft(project.name);
      return;
    }
    try {
      await renameProject(cleaned);
    } catch {
      setNameDraft(project.name);
    }
  };

  return (
    <header className="topbar">
      <div className="brand" aria-label="网页随心">
        <span className="brand__mark" aria-hidden="true">
          <Scissors size={20} strokeWidth={2} />
        </span>
        <span className="brand__text">
          <strong>网页随心</strong>
          <span className="brand__micro">CUT · BATCH · DELIVER</span>
        </span>
      </div>

      <span className="topbar__divider" aria-hidden="true" />

      <div className="project-block">
        <label htmlFor="project-name-input" className="micro-label">
          项目
        </label>
        <input
          id="project-name-input"
          className="project-name-input"
          value={nameDraft}
          maxLength={60}
          spellCheck={false}
          aria-label="项目名称"
          onChange={(event) => setNameDraft(event.target.value)}
          onBlur={() => void commitName()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              (event.target as HTMLInputElement).blur();
            }
            if (event.key === 'Escape') {
              cancelledRef.current = true;
              setNameDraft(project.name);
              (event.target as HTMLInputElement).blur();
            }
          }}
        />
      </div>

      <div className="topbar__spacer" />

      <div className="local-chip" title="媒体文件保存在本机临时目录，不上传到云端。">
        <HardDrive size={14} aria-hidden="true" />
        <span>本机处理</span>
        <i aria-hidden="true" />
        <span>FFmpeg 就绪</span>
      </div>

      <div className={`run-state run-state--${overall.status}`} title={overall.hint} aria-live="polite">
        <span className="run-state__icon" aria-hidden="true">
          <StatusGlyph status={overall.status} size={18} />
        </span>
        <span className="run-state__copy">
          <span className="run-state__eyebrow">运行状态</span>
          <strong className="run-state__label">{overall.label}</strong>
          <span className="run-state__hint">{overall.hint}</span>
        </span>
        {isRunning ? (
          <div className="run-state__bar">
            <ProgressBar value={overall.progress} label="整批真实进度" />
          </div>
        ) : null}
      </div>

      <button
        type="button"
        className={`run-button ${isRunning ? 'run-button--running' : ''}`}
        disabled={disabled}
        onClick={() => void run()}
        title={reason}
        aria-label="运行流水线"
        aria-describedby="run-disabled-reason"
      >
        {startingRun ? <Spinner size={18} /> : isRunning ? <LockKeyhole size={17} aria-hidden="true" /> : <Play size={18} fill="currentColor" strokeWidth={2.2} aria-hidden="true" />}
        <span>运行</span>
      </button>
      <span id="run-disabled-reason" className="sr-only">
        {reason}
      </span>
    </header>
  );
}
