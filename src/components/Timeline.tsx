import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Plus, Trash2, Volume2, VolumeX, Play, Pause } from 'lucide-react';
import type { AssetView, Segment, ValidationError } from '../../shared/types';
import { clamp, formatTimecode } from '../../shared/format';
import { ApiError } from '../api';
import { useApp } from '../store';

interface Draft {
  id: string;
  start: number;
  end: number;
}

interface DragState {
  id: string;
  mode: 'start' | 'end';
  initialStart: number;
  initialEnd: number;
  startClientX: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function evenNumberString(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return '修改未保存，请重试。';
}

function SegmentCard({
  segment,
  ordinal,
  selected,
  locked,
  errors,
  onSelect,
}: {
  segment: Segment;
  ordinal: number;
  selected: boolean;
  locked: boolean;
  errors: ValidationError[];
  onSelect: () => void;
}) {
  const updateSegment = useApp((state) => state.updateSegment);
  const deleteSegment = useApp((state) => state.deleteSegment);
  const [name, setName] = useState(segment.name);
  const [start, setStart] = useState(evenNumberString(segment.start));
  const [end, setEnd] = useState(evenNumberString(segment.end));
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setName(segment.name);
    setStart(evenNumberString(segment.start));
    setEnd(evenNumberString(segment.end));
  }, [segment.id, segment.name, segment.start, segment.end]);

  const commitName = async () => {
    const next = name.trim();
    if (next === segment.name) {
      setName(segment.name);
      return;
    }
    if (!next) {
      setLocalError('片段名称不能为空。');
      setName(segment.name);
      return;
    }
    try {
      await updateSegment(segment.id, { name: next });
      setLocalError(null);
    } catch (error) {
      setLocalError(errorMessage(error));
      setName(segment.name);
    }
  };

  const commitTime = async (field: 'start' | 'end', raw: string) => {
    const original = field === 'start' ? segment.start : segment.end;
    const value = Number(raw);
    const reset = () => {
      if (field === 'start') setStart(evenNumberString(segment.start));
      else setEnd(evenNumberString(segment.end));
    };
    if (raw.trim() === '' || !Number.isFinite(value)) {
      setLocalError('请输入有效的秒数。');
      reset();
      return;
    }
    if (Math.abs(value - original) < 0.0005) {
      reset();
      return;
    }
    try {
      await updateSegment(segment.id, { [field]: round2(value) });
      setLocalError(null);
    } catch (error) {
      setLocalError(errorMessage(error));
      reset();
    }
  };

  const shownErrors = errors.slice(0, 3);
  const invalidFields = new Set(errors.map((error) => error.field));
  const length = segment.end - segment.start;

  return (
    <div
      className={`segment-card ${selected ? 'is-selected' : ''} ${shownErrors.length > 0 ? 'has-error' : ''}`}
      data-testid="segment-card"
      data-segment-id={segment.id}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('input,button')) return;
        onSelect();
      }}
    >
      <div className="segment-card__top">
        <span className={`segment-ordinal seg-tone-${(ordinal - 1) % 5}`}>{String(ordinal).padStart(2, '0')}</span>
        <input
          className="segment-name-input"
          aria-label={`片段 ${String(ordinal).padStart(2, '0')} 名称`}
          value={name}
          maxLength={60}
          disabled={locked}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => void commitName()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              (event.target as HTMLInputElement).blur();
            }
            if (event.key === 'Escape') {
              setName(segment.name);
              (event.target as HTMLInputElement).blur();
            }
          }}
        />
        <button
          type="button"
          className="icon-button icon-button--quiet segment-delete"
          aria-label={`删除片段 ${String(ordinal).padStart(2, '0')}「${segment.name}」`}
          title={locked ? '运行中已锁定' : '删除这个片段'}
          disabled={locked}
          onClick={() => void deleteSegment(segment.id)}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="segment-card__times">
        <label>
          <span>入点</span>
          <span className="time-input-wrap">
            <input
              aria-label={`片段 ${String(ordinal).padStart(2, '0')} 入点（秒）`}
              type="number"
              inputMode="decimal"
              step="0.01"
              value={start}
              disabled={locked}
              aria-invalid={invalidFields.has('start') || invalidFields.has('time')}
              onChange={(event) => setStart(event.target.value)}
              onBlur={() => void commitTime('start', start)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                if (event.key === 'Escape') {
                  setStart(evenNumberString(segment.start));
                  (event.target as HTMLInputElement).blur();
                }
              }}
            />
            <i>s</i>
          </span>
        </label>
        <span className="time-arrow" aria-hidden="true">
          →
        </span>
        <label>
          <span>出点</span>
          <span className="time-input-wrap">
            <input
              aria-label={`片段 ${String(ordinal).padStart(2, '0')} 出点（秒）`}
              type="number"
              inputMode="decimal"
              step="0.01"
              value={end}
              disabled={locked}
              aria-invalid={invalidFields.has('end') || invalidFields.has('time')}
              onChange={(event) => setEnd(event.target.value)}
              onBlur={() => void commitTime('end', end)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                if (event.key === 'Escape') {
                  setEnd(evenNumberString(segment.end));
                  (event.target as HTMLInputElement).blur();
                }
              }}
            />
            <i>s</i>
          </span>
        </label>
        <span className="segment-duration" title="片段时长">
          {Number.isFinite(length) ? `${Math.max(0, length).toFixed(2)} s` : '—'}
        </span>
      </div>
      {localError ? <p className="segment-card__error">{localError}</p> : null}
      {shownErrors.map((error, index) => (
        <p className="segment-card__error" key={`${error.code}-${index}`}>
          {error.message}
        </p>
      ))}
    </div>
  );
}

export function Timeline() {
  const project = useApp((state) => state.project);
  const selectedSegmentId = useApp((state) => state.selectedSegmentId);
  const setSelectedSegmentId = useApp((state) => state.setSelectedSegmentId);
  const updateSegment = useApp((state) => state.updateSegment);
  const addSegmentAt = useApp((state) => state.addSegmentAt);

  const asset: AssetView | null = project?.asset ?? null;
  const duration = asset?.metadata.duration ?? 0;
  const locked = project?.currentRun?.status === 'running';
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const scrubbingRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const scaleRef = useRef<HTMLDivElement>(null);
  const layersRef = useRef<HTMLDivElement>(null);
  const previousSelectedRef = useRef<string | null>(null);

  const segments = project?.segments ?? [];
  const orderedBase = useMemo(
    () => [...segments].sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id)),
    [segments],
  );
  const activeSegment =
    segments.find((segment) => segment.id === selectedSegmentId) ?? orderedBase[0] ?? null;

  const displaySegments = useMemo(
    () =>
      [...segments]
        .map((segment) => (draft && draft.id === segment.id ? { ...segment, start: draft.start, end: draft.end } : segment))
        .sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id)),
    [segments, draft],
  );

  const laneData = useMemo(() => {
    const laneEnds: number[] = [];
    const assigned = new Map<string, number>();
    for (const segment of displaySegments) {
      let lane = laneEnds.findIndex((laneEnd) => segment.start >= laneEnd - 1e-6);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(segment.end);
      } else {
        laneEnds[lane] = Math.max(laneEnds[lane], segment.end);
      }
      assigned.set(segment.id, lane);
    }
    return { laneCount: Math.max(1, laneEnds.length), assigned };
  }, [displaySegments]);

  const errorsBySegment = useMemo(() => {
    const map = new Map<string, ValidationError[]>();
    for (const error of project?.validationErrors ?? []) {
      if (!error.segmentId) continue;
      const list = map.get(error.segmentId) ?? [];
      list.push(error);
      map.set(error.segmentId, list);
    }
    return map;
  }, [project?.validationErrors]);

  const ticks = useMemo(() => {
    return Array.from({ length: 7 }, (_, index) => (duration * index) / 6);
  }, [duration]);

  useEffect(() => {
    const video = videoRef.current;
    if (video) video.pause();
    setPlaying(false);
    setCurrentTime(0);
    setMediaError(null);
    setDraft(null);
    draftRef.current = null;
    dragRef.current = null;
    previousSelectedRef.current = null;
  }, [asset?.id]);

  useEffect(() => {
    if (!activeSegment) return;
    if (previousSelectedRef.current === activeSegment.id) return;
    previousSelectedRef.current = activeSegment.id;
    const video = videoRef.current;
    const start = clamp(activeSegment.start, 0, duration || activeSegment.start);
    if (video && Number.isFinite(start)) {
      try {
        video.currentTime = start;
      } catch {
        // Metadata may not be ready yet; loadedmetadata will reset to 0.
      }
    }
    setCurrentTime(start);
  }, [activeSegment, duration]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const video = videoRef.current;
      if (!video) return;
      const next = clamp(video.currentTime, 0, duration);
      setCurrentTime(next);
      if (!video.paused && !video.ended) {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, duration]);

  if (!project || !asset) {
    return <div className="dock-empty">导入素材后，这里会出现真实预览与时间轴。</div>;
  }

  const seekTo = (time: number) => {
    const next = clamp(time, 0, duration);
    const video = videoRef.current;
    if (video) {
      try {
        video.currentTime = next;
      } catch {
        // ignore — metadata not loaded yet
      }
    }
    setCurrentTime(next);
  };

  const togglePlay = async () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      if (video.ended) seekTo(0);
      try {
        await video.play();
        setMediaError(null);
        setPlaying(true);
      } catch {
        setMediaError('浏览器未能播放预览。请确认素材为浏览器可解码的格式，或刷新页面重试。');
        setPlaying(false);
      }
    } else {
      video.pause();
      setPlaying(false);
      setCurrentTime(clamp(video.currentTime, 0, duration));
    }
  };

  const selectSegment = (segment: Segment) => {
    setSelectedSegmentId(segment.id);
    seekTo(segment.start);
  };

  const seekFromClientX = (clientX: number) => {
    const rect = scaleRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    seekTo(ratio * duration);
  };

  const onScalePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    scrubbingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    seekFromClientX(event.clientX);
  };
  const onScalePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (scrubbingRef.current) seekFromClientX(event.clientX);
  };
  const onScalePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    scrubbingRef.current = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  };

  const beginHandleDrag = (
    event: ReactPointerEvent<HTMLSpanElement>,
    segment: Segment,
    mode: 'start' | 'end',
  ) => {
    if (locked || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setSelectedSegmentId(segment.id);
    dragRef.current = {
      id: segment.id,
      mode,
      initialStart: segment.start,
      initialEnd: segment.end,
      startClientX: event.clientX,
    };
    const nextDraft = { id: segment.id, start: segment.start, end: segment.end };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveHandleDrag = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    const layers = layersRef.current;
    if (!drag || !layers) return;
    const rect = layers.getBoundingClientRect();
    if (rect.width <= 0) return;
    const deltaSeconds = ((event.clientX - drag.startClientX) / rect.width) * duration;
    let nextStart = drag.initialStart;
    let nextEnd = drag.initialEnd;
    if (drag.mode === 'start') {
      nextStart = clamp(drag.initialStart + deltaSeconds, 0, drag.initialEnd - 0.05);
    } else {
      nextEnd = clamp(drag.initialEnd + deltaSeconds, drag.initialStart + 0.05, duration);
    }
    const nextDraft: Draft = { id: drag.id, start: round2(nextStart), end: round2(nextEnd) };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
  };

  const endHandleDrag = async (event: ReactPointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    const finalDraft = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (
      finalDraft &&
      (Math.abs(finalDraft.start - drag.initialStart) > 0.001 || Math.abs(finalDraft.end - drag.initialEnd) > 0.001)
    ) {
      await updateSegment(drag.id, { start: finalDraft.start, end: finalDraft.end }).catch(() => undefined);
    }
  };

  const cancelHandleDrag = () => {
    dragRef.current = null;
    draftRef.current = null;
    setDraft(null);
  };

  const setInToPlayhead = async () => {
    if (!activeSegment || locked) return;
    await updateSegment(activeSegment.id, { start: round2(clamp(currentTime, 0, duration)) }).catch(() => undefined);
  };
  const setOutToPlayhead = async () => {
    if (!activeSegment || locked) return;
    await updateSegment(activeSegment.id, { end: round2(clamp(currentTime, 0, duration)) }).catch(() => undefined);
  };
  const addAtPlayhead = async () => {
    if (locked || segments.length >= project.limits.maxSegments) return;
    const defaultLength = Math.min(3, duration);
    const minimum = Math.min(project.settings.minSegmentDuration, duration);
    let start = clamp(currentTime, 0, Math.max(0, duration - minimum));
    let end = Math.min(duration, start + defaultLength);
    if (end - start < minimum - 1e-6) {
      // Too close to the end for a valid clip: fall back to a full default window ending at media end.
      start = Math.max(0, end - defaultLength);
    }
    await addSegmentAt(round2(start), round2(end));
  };

  const playheadPercent = duration > 0 ? clamp(currentTime / duration, 0, 1) * 100 : 0;

  return (
    <div className="timeline">
      <div className="timeline-main">
        <div className="preview-panel">
          <div className="preview-frame">
            <video
              ref={videoRef}
              src={asset.previewUrl}
              preload="metadata"
              playsInline
              muted={muted}
              aria-label={`素材预览：${asset.originalName}`}
              onLoadedMetadata={() => {
                const video = videoRef.current;
                if (video) {
                  const start = clamp(activeSegment?.start ?? 0, 0, duration);
                  video.currentTime = start;
                  setCurrentTime(start);
                }
              }}
              onTimeUpdate={(event) => {
                if (!scrubbingRef.current) setCurrentTime(clamp(event.currentTarget.currentTime, 0, duration));
              }}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onError={() => setMediaError('预览无法加载。素材仍在本地，可尝试刷新页面或更换为 H.264/AAC MP4。')}
            />
            <span className="preview-chip">真实预览</span>
            <span className="preview-size">
              {asset.metadata.width}×{asset.metadata.height}
            </span>
            {mediaError ? (
              <div className="preview-error" role="alert">
                {mediaError}
              </div>
            ) : null}
            <button
              type="button"
              className="preview-hit"
              onClick={() => void togglePlay()}
              aria-label={playing ? '暂停预览' : '播放预览'}
              tabIndex={-1}
            />
          </div>
          <div className="transport" aria-label="预览控制">
            <button
              type="button"
              className="transport__play"
              onClick={() => void togglePlay()}
              aria-label={playing ? '暂停预览' : '播放预览'}
              title={playing ? '暂停' : '播放'}
            >
              {playing ? <Pause size={15} fill="currentColor" aria-hidden="true" /> : <Play size={15} fill="currentColor" aria-hidden="true" />}
            </button>
            <button type="button" className="transport__skip" onClick={() => seekTo(currentTime - 1)} aria-label="后退 1 秒">
              −1s
            </button>
            <button type="button" className="transport__skip" onClick={() => seekTo(currentTime + 1)} aria-label="前进 1 秒">
              +1s
            </button>
            <span className="transport__time">
              <strong>{formatTimecode(currentTime)}</strong>
              <span>/ {formatTimecode(duration)}</span>
            </span>
            <button
              type="button"
              className="transport__mute"
              onClick={() => setMuted((value) => !value)}
              aria-label={muted ? '取消静音' : '静音'}
              aria-pressed={muted}
              title={muted ? '取消静音（当前静音）' : '静音'}
            >
              {muted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
            </button>
          </div>
        </div>

        <div className="timeline-editor">
          <div className="timeline-topline">
            <span className="timeline-hint">点击缩略图或刻度跳转播放头；选中色块后拖动两端微调</span>
            <div className="timeline-actions">
              <button
                type="button"
                className="mini-button"
                disabled={locked || !activeSegment}
                onClick={() => void setInToPlayhead()}
                title="把当前选中片段的入点设为播放头位置"
              >
                设为入点
              </button>
              <button
                type="button"
                className="mini-button"
                disabled={locked || !activeSegment}
                onClick={() => void setOutToPlayhead()}
                title="把当前选中片段的出点设为播放头位置"
              >
                设为出点
              </button>
              <button
                type="button"
                className="mini-button mini-button--accent"
                disabled={locked || segments.length >= project.limits.maxSegments}
                onClick={() => void addAtPlayhead()}
                title={
                  segments.length >= project.limits.maxSegments
                    ? `最多 ${project.limits.maxSegments} 个片段`
                    : '以播放头为起点添加一个约 3 秒的片段，随后可精确修改'
                }
              >
                <Plus size={13} aria-hidden="true" />
                添加片段
              </button>
            </div>
          </div>

          <div className="timeline-layers" ref={layersRef}>
            <div
              className="timeline-scale"
              ref={scaleRef}
              onPointerDown={onScalePointerDown}
              onPointerMove={onScalePointerMove}
              onPointerUp={onScalePointerEnd}
              onPointerCancel={onScalePointerEnd}
              role="presentation"
            >
              <div className="filmstrip" aria-label="素材缩略图条">
                {asset.thumbnailUrls.map((url, index) => (
                  <img key={url} src={url} alt="" draggable={false} loading="eager" />
                ))}
              </div>
              <div className="timeline-ruler" aria-hidden="true">
                {ticks.map((time, index) => (
                  <span
                    key={index}
                    className={`ruler-tick ruler-tick--${index === 0 ? 'first' : index === ticks.length - 1 ? 'last' : 'mid'}`}
                    style={{ left: `${(time / (duration || 1)) * 100}%` }}
                  >
                    <i />
                    <em>{formatTimecode(time, false)}</em>
                  </span>
                ))}
              </div>
            </div>

            <div className="timeline-tracks">
              {Array.from({ length: laneData.laneCount }, (_, lane) => (
                <div className="segment-lane" key={lane}>
                  {displaySegments
                    .filter((segment) => laneData.assigned.get(segment.id) === lane)
                    .map((segment) => {
                      const ordinal = orderedBase.findIndex((item) => item.id === segment.id) + 1;
                      const left = clamp(segment.start / (duration || 1), 0, 1) * 100;
                      const right = clamp(segment.end / (duration || 1), 0, 1) * 100;
                      const width = Math.max(0.8, right - left);
                      const selected = activeSegment?.id === segment.id;
                      const segmentErrors = errorsBySegment.get(segment.id) ?? [];
                      return (
                        <div
                          key={segment.id}
                          className={`segment-block seg-tone-${(ordinal - 1) % 5} ${selected ? 'is-selected' : ''} ${segmentErrors.length > 0 ? 'has-error' : ''}`}
                          style={{ left: `${left}%`, width: `${width}%` }}
                          role="button"
                          tabIndex={0}
                          aria-pressed={selected}
                          aria-label={`片段 ${String(ordinal).padStart(2, '0')}「${segment.name}」，${segment.start.toFixed(2)} 到 ${segment.end.toFixed(2)} 秒${segmentErrors.length > 0 ? '，存在问题' : ''}`}
                          title={`${segment.name} · ${segment.start.toFixed(2)}s → ${segment.end.toFixed(2)}s`}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (!dragRef.current) selectSegment(segment);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              selectSegment(segment);
                            }
                          }}
                        >
                          <span className="segment-block__ord">{String(ordinal).padStart(2, '0')}</span>
                          <span className="segment-block__name">{segment.name}</span>
                          {segmentErrors.length > 0 ? <span className="segment-block__warn" aria-hidden="true">!</span> : null}
                          {selected && !locked ? (
                            <>
                              <span
                                className="segment-handle segment-handle--start"
                                aria-hidden="true"
                                title="拖动调整入点（键盘可在下方输入秒数）"
                                onPointerDown={(event) => beginHandleDrag(event, segment, 'start')}
                                onPointerMove={moveHandleDrag}
                                onPointerUp={(event) => void endHandleDrag(event)}
                                onPointerCancel={cancelHandleDrag}
                                onClick={(event) => event.stopPropagation()}
                              />
                              <span
                                className="segment-handle segment-handle--end"
                                aria-hidden="true"
                                title="拖动调整出点（键盘可在下方输入秒数）"
                                onPointerDown={(event) => beginHandleDrag(event, segment, 'end')}
                                onPointerMove={moveHandleDrag}
                                onPointerUp={(event) => void endHandleDrag(event)}
                                onPointerCancel={cancelHandleDrag}
                                onClick={(event) => event.stopPropagation()}
                              />
                            </>
                          ) : null}
                        </div>
                      );
                    })}
                </div>
              ))}
            </div>

            <div className="timeline-playhead" style={{ left: `${playheadPercent}%` }} aria-hidden="true">
              <span />
            </div>
          </div>
        </div>
      </div>

      <div className="segment-cards" aria-label="片段列表">
        {displaySegments.length === 0 ? (
          <div className="segment-cards__empty">
            <span>还没有片段。</span>
            <span>把播放头移到想要的位置，点击上方「添加片段」，或直接用当前时间创建一个区间。</span>
          </div>
        ) : (
          displaySegments.map((segment) => {
            const ordinal = orderedBase.findIndex((item) => item.id === segment.id) + 1;
            const baseSegment = segments.find((item) => item.id === segment.id) ?? segment;
            return (
              <SegmentCard
                key={segment.id}
                segment={baseSegment}
                ordinal={ordinal}
                selected={activeSegment?.id === segment.id}
                locked={Boolean(locked)}
                errors={errorsBySegment.get(segment.id) ?? []}
                onSelect={() => selectSegment(baseSegment)}
              />
            );
          })
        )}
      </div>
    </div>
  );
}
