import type { CSSProperties } from 'react';
import {
  AudioLines,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleX,
  Clock3,
  History,
  LoaderCircle,
  PackageCheck,
  ScanLine,
  Scissors,
  SlidersHorizontal,
  UploadCloud,
  type LucideIcon,
} from 'lucide-react';
import type { NodeStatus, PipelineNodeKey } from '../../shared/types';

export const NODE_ICONS: Record<PipelineNodeKey, LucideIcon> = {
  import: UploadCloud,
  parse: ScanLine,
  mark: Scissors,
  output: SlidersHorizontal,
  audio: AudioLines,
  export: PackageCheck,
};

export function NodeGlyph({ nodeKey, size = 17 }: { nodeKey: PipelineNodeKey; size?: number }) {
  const Icon = NODE_ICONS[nodeKey];
  return <Icon size={size} strokeWidth={1.8} aria-hidden="true" />;
}

const STATUS_ICONS: Record<NodeStatus, LucideIcon> = {
  unconfigured: CircleDashed,
  ready: Circle,
  queued: Clock3,
  running: LoaderCircle,
  success: CircleCheck,
  partial_failure: CircleAlert,
  failed: CircleX,
  skipped: CircleSlash,
  stale: History,
};

export function StatusGlyph({
  status,
  size = 14,
  className = '',
}: {
  status: NodeStatus;
  size?: number;
  className?: string;
}) {
  const Icon = STATUS_ICONS[status];
  const motion = status === 'running' ? 'status-glyph--spin' : status === 'queued' ? 'status-glyph--pulse' : '';
  return (
    <span className={`status-glyph status-glyph--${status} ${motion} ${className}`} aria-hidden="true">
      <Icon size={size} strokeWidth={2} />
    </span>
  );
}

export function StatusPill({
  status,
  label,
  compact = false,
}: {
  status: NodeStatus;
  label: string;
  compact?: boolean;
}) {
  return (
    <span className={`status-pill status-pill--${status} ${compact ? 'status-pill--compact' : ''}`}>
      <StatusGlyph status={status} size={compact ? 12 : 13} />
      <span>{label}</span>
    </span>
  );
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Spinner({ size = 16, className = '' }: { size?: number; className?: string }) {
  return (
    <LoaderCircle size={size} className={`spin ${className}`} aria-hidden="true" strokeWidth={2} />
  );
}

export function ProgressBar({
  value,
  indeterminate = false,
  className = '',
  label,
}: {
  value?: number | null;
  indeterminate?: boolean;
  className?: string;
  label?: string;
}) {
  const style: CSSProperties | undefined =
    !indeterminate && value != null ? { width: `${Math.min(100, Math.max(0, value))}%` } : undefined;
  return (
    <div
      className={`progress ${indeterminate ? 'progress--indeterminate' : ''} ${className}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate || value == null ? undefined : Math.round(value)}
      aria-valuetext={indeterminate || value == null ? '处理中，进度暂不确定' : `${Math.round(value)}%`}
    >
      <span className="progress__fill" style={style} />
    </div>
  );
}

export function formatSize(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB'];
  let n = value / 1024;
  let unit = 0;
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit += 1;
  }
  return `${n.toFixed(n >= 100 ? 0 : n >= 10 ? 1 : 2)} ${units[unit]}`;
}
