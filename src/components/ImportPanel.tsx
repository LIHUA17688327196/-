import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CircleAlert,
  FileVideo,
  Info,
  Link2,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { formatBytes } from '../../shared/format';
import { useApp } from '../store';
import { ConfirmDialog } from './ConfirmDialog';
import { Spinner } from './Ui';

type SourceTab = 'local' | 'link';
type PendingConfirm = { kind: 'replace' | 'remove'; file?: File };

export function ImportPanel() {
  const project = useApp((state) => state.project);
  const uploading = useApp((state) => state.uploading);
  const urlImporting = useApp((state) => state.urlImporting);
  const importError = useApp((state) => state.importError);
  const uploadAsset = useApp((state) => state.uploadAsset);
  const importFromUrl = useApp((state) => state.importFromUrl);
  const removeAsset = useApp((state) => state.removeAsset);
  const clearImportError = useApp((state) => state.clearImportError);
  const letImportError = useApp((state) => state.letImportError);

  const [tab, setTab] = useState<SourceTab>('local');
  const [url, setUrl] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropzoneRef = useRef<HTMLButtonElement>(null);
  const projectId = project?.id;

  useEffect(() => {
    setTab('local');
    setUrl('');
    setConfirm(null);
    setDragOver(false);
  }, [projectId]);

  if (!project) return null;
  const locked = project.currentRun?.status === 'running';
  const busy = uploading || urlImporting;
  const asset = project.asset;

  const pickFile = (file: File | null | undefined) => {
    if (!file || locked || busy) return;
    if (asset) setConfirm({ kind: 'replace', file });
    else void uploadAsset(file);
  };

  const switchToLocal = () => {
    setTab('local');
    clearImportError();
    window.setTimeout(() => dropzoneRef.current?.focus(), 0);
  };

  const confirmPending = async () => {
    if (!confirm) return;
    setConfirmBusy(true);
    try {
      if (confirm.kind === 'replace' && confirm.file) await uploadAsset(confirm.file);
      else if (confirm.kind === 'remove') await removeAsset();
    } finally {
      setConfirmBusy(false);
      setConfirm(null);
    }
  };

  const submitUrl = async () => {
    if (locked || busy) return;
    const value = url.trim();
    if (!value) {
      letImportError('请输入一个公开视频直链（http/https）。');
      return;
    }
    const ok = await importFromUrl(value);
    if (ok) setUrl('');
  };

  const clearCount = project.segments.length + (project.currentRun ? 1 : 0);

  return (
    <div className="panel import-panel">
      {locked ? (
        <div className="lock-note">
          <LockKeyhole size={14} aria-hidden="true" />
          <span>运行进行中，素材已锁定。等待本轮结束后才能更换或移除。</span>
        </div>
      ) : null}

      {asset ? (
        <div className="asset-now" data-testid="current-asset">
          <span className="asset-now__icon" aria-hidden="true">
            <FileVideo size={19} />
          </span>
          <div className="asset-now__copy">
            <strong title={asset.originalName}>{asset.originalName}</strong>
            <span>
              {asset.sourceType === 'upload' ? '本地文件' : '网页直链'} · {formatBytes(asset.size)} · {asset.metadata.width}×{asset.metadata.height}
            </span>
          </div>
          <div className="asset-now__actions">
            <button
              type="button"
              className="mini-button"
              disabled={locked || busy}
              onClick={() => inputRef.current?.click()}
              title="选择新文件后将先确认是否清空旧内容"
            >
              <RefreshCw size={12} aria-hidden="true" />
              更换
            </button>
            <button
              type="button"
              className="mini-button mini-button--danger"
              disabled={locked || busy}
              onClick={() => setConfirm({ kind: 'remove' })}
            >
              <Trash2 size={12} aria-hidden="true" />
              移除
            </button>
          </div>
        </div>
      ) : null}

      <div className="source-tabs" role="tablist" aria-label="素材来源">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'local'}
          aria-controls="source-local-panel"
          className={`source-tab ${tab === 'local' ? 'is-active' : ''}`}
          onClick={() => {
            setTab('local');
            clearImportError();
          }}
        >
          <UploadCloud size={15} aria-hidden="true" />
          本地文件
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'link'}
          aria-controls="source-link-panel"
          className={`source-tab ${tab === 'link' ? 'is-active' : ''}`}
          onClick={() => {
            setTab('link');
            clearImportError();
          }}
        >
          <Link2 size={15} aria-hidden="true" />
          网页链接
          <span className="exp-tag">实验性</span>
        </button>
      </div>

      <p className="source-note">
        <Info size={13} aria-hidden="true" />
        <span>网页链接解析属于尽力支持；演示请优先使用本地文件。</span>
      </p>

      <input
        ref={inputRef}
        className="sr-only"
        type="file"
        accept="video/*,.mkv,.mov,.webm,.m4v,.ts,.avi"
        tabIndex={-1}
        aria-label="选择本地视频文件"
        data-testid="asset-file-input"
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          event.target.value = '';
          pickFile(file);
        }}
      />

      {importError ? (
        <div className="inline-alert inline-alert--error" role="alert" data-testid="import-error">
          <CircleAlert size={17} aria-hidden="true" />
          <div className="inline-alert__copy">
            <strong>{tab === 'link' ? '网页链接没有导入成功' : '素材没有导入成功'}</strong>
            <p>{importError}</p>
            {asset ? <small>当前素材、片段与已有结果保持不变。</small> : null}
          </div>
          {tab === 'link' ? (
            <button type="button" className="button button--ghost button--compact" onClick={switchToLocal} data-testid="switch-local">
              改用本地文件
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {tab === 'local' ? (
        <div id="source-local-panel" role="tabpanel" className="source-panel">
          <button
            ref={dropzoneRef}
            type="button"
            className={`dropzone ${dragOver ? 'is-dragover' : ''} ${uploading ? 'is-busy' : ''}`}
            disabled={locked || busy}
            aria-label={uploading ? '正在上传并解析素材' : '选择或拖入本地视频文件'}
            data-testid="local-dropzone"
            onClick={() => {
              if (!locked && !busy) inputRef.current?.click();
            }}
            onDragOver={(event) => {
              event.preventDefault();
              if (!locked && !busy) setDragOver(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              if (locked || busy) return;
              pickFile(event.dataTransfer.files?.[0]);
            }}
          >
            {uploading ? (
              <>
                <span className="dropzone__icon dropzone__icon--busy">
                  <Spinner size={24} />
                </span>
                <strong>正在上传并解析素材…</strong>
                <span>ffprobe 校验 → 元数据 → 预览与缩略图</span>
                <span className="dropzone__working">
                  <i />
                </span>
                <em>所有步骤都在本机真实执行，完成后才会进入时间轴</em>
              </>
            ) : (
              <>
                <span className="dropzone__icon">
                  <UploadCloud size={24} aria-hidden="true" />
                </span>
                <strong>{dragOver ? '松开鼠标，导入这段视频' : asset ? '拖入或点击选择新文件…' : '拖入视频，或点击选择文件'}</strong>
                <span>MP4 / MOV / MKV / WebM 等 · 最大 {project.capabilities.maxUploadMb} MB</span>
                <em>
                  <ShieldCheck size={12} aria-hidden="true" />
                  由 ffprobe 校验真实媒体内容，不依赖扩展名
                </em>
              </>
            )}
          </button>
          <p className="field-note">
            导入后会清空此前的片段与运行结果；更换或移除素材前会再次确认。素材只保存在本机临时目录。
          </p>
        </div>
      ) : (
        <div id="source-link-panel" role="tabpanel" className="source-panel">
          <form
            className="url-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submitUrl();
            }}
          >
            <label htmlFor="video-url-input" className="field-label">
              公开视频直链
            </label>
            <div className="url-row">
              <Link2 size={15} aria-hidden="true" className="url-row__icon" />
              <input
                id="video-url-input"
                type="url"
                inputMode="url"
                autoComplete="off"
                placeholder="https://example.com/video.mp4"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                disabled={locked || busy}
                aria-invalid={Boolean(importError) && tab === 'link'}
              />
            </div>
            <button
              type="submit"
              className="button button--primary button--compact button--full"
              disabled={locked || busy || !url.trim()}
              data-testid="import-url-button"
            >
              {urlImporting ? <Spinner size={14} /> : <Link2 size={14} aria-hidden="true" />}
              {urlImporting ? '正在安全校验并下载…' : '解析链接'}
            </button>
          </form>
          <div className="url-rules">
            <p>
              <ShieldCheck size={13} aria-hidden="true" />
              仅允许公网 http/https 直链；自动拒绝 localhost、内网地址、私网重定向与 file://；带超时、重定向上限和大小上限。
            </p>
            <p>
              <CircleAlert size={13} aria-hidden="true" />
              YouTube / Bilibili 页面解析当前未启用，不支持登录、付费墙、DRM 或 HLS 播放列表。失败时请直接改用本地文件。
            </p>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === 'replace' ? '更换素材并清空当前内容？' : '移除素材并清空当前内容？'}
        confirmLabel={confirm?.kind === 'replace' ? '清空并更换' : '移除并清空'}
        tone="danger"
        busy={confirmBusy}
        onClose={() => {
          if (!confirmBusy) setConfirm(null);
        }}
        onConfirm={() => void confirmPending()}
      >
        {confirm?.kind === 'replace' && confirm.file ? (
          <p>
            新素材：<strong>{confirm.file.name}</strong>
          </p>
        ) : null}
        <p>
          {clearCount > 0
            ? '将清空当前片段、运行结果与旧产物引用，并按新素材重新开始。此操作不可撤销。'
            : '将清空当前素材，并删除与它关联的临时预览与缩略图。此操作不可撤销。'}
        </p>
        <p className="confirm-dialog__hint">刷新或关闭页面同样不会恢复项目。</p>
      </ConfirmDialog>
    </div>
  );
}
