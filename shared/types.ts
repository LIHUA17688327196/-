export type OptionalNodeType = 'output' | 'audio';
export type PipelineNodeKey = 'import' | 'parse' | 'mark' | OptionalNodeType | 'export';

export type NodeStatus =
  | 'unconfigured'
  | 'ready'
  | 'queued'
  | 'running'
  | 'success'
  | 'partial_failure'
  | 'failed'
  | 'skipped'
  | 'stale';

export type ResolutionPreset = 'source' | '1080p' | '720p' | '480p';
export type BitratePreset = 'auto' | '2' | '4' | '8';
export type ContainerPreset = 'mp4' | 'webm';
export type AudioFormat = 'mp3' | 'm4a' | 'wav';
export type AudioMode = 'only' | 'with-video';

export interface OutputConfig {
  resolution: ResolutionPreset;
  bitrate: BitratePreset;
  container: ContainerPreset;
}

export interface AudioConfig {
  mode: AudioMode;
  format: AudioFormat;
}

export interface ProjectSettings {
  concurrency: number;
  minSegmentDuration: number;
}

export interface MediaMetadata {
  duration: number;
  /** Display dimensions after applying rotation metadata. */
  width: number;
  height: number;
  /** Raw coded dimensions before rotation. */
  sourceWidth: number;
  sourceHeight: number;
  rotation: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
  bitRate: number | null;
  pixelFormat: string | null;
  container: string;
  formatName: string;
  majorBrand: string | null;
}

export interface AssetView {
  id: string;
  originalName: string;
  sourceType: 'upload' | 'url';
  sourceUrl: string | null;
  size: number;
  createdAt: string;
  metadata: MediaMetadata;
  previewUrl: string;
  thumbnailUrls: string[];
  previewKind: 'original' | 'proxy';
}

export interface Segment {
  id: string;
  name: string;
  start: number;
  end: number;
}

export interface ValidationError {
  node: PipelineNodeKey;
  segmentId?: string;
  field?: string;
  code: string;
  message: string;
}

export type TaskStatus = 'queued' | 'processing' | 'success' | 'failed';
export type TaskStage = 'queued' | 'prepare' | 'video' | 'audio' | 'verify' | 'done' | 'failed';
export type ArtifactKind = 'video' | 'audio';
export type ArtifactFormat = 'mp4' | 'webm' | 'mp3' | 'm4a' | 'wav';

export interface OutputPlanItem {
  kind: ArtifactKind;
  format: ArtifactFormat;
}

export interface ArtifactView {
  id: string;
  kind: ArtifactKind;
  format: ArtifactFormat;
  mimeType: string;
  filename: string;
  size: number;
  duration: number;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  fileUrl: string;
  downloadUrl: string;
}

export interface TaskFailure {
  stage: TaskStage;
  stageLabel: string;
  message: string;
}

export interface TaskView {
  id: string;
  order: number;
  segmentId: string;
  segmentName: string;
  start: number;
  end: number;
  duration: number;
  status: TaskStatus;
  stage: TaskStage;
  stageLabel: string;
  progress: number | null;
  attempts: number;
  error: TaskFailure | null;
  artifacts: ArtifactView[];
  outputs: OutputPlanItem[];
}

export interface RunCounts {
  total: number;
  queued: number;
  processing: number;
  success: number;
  failed: number;
}

export type RunStatus = 'running' | 'success' | 'partial_failure' | 'failed';

export interface RunView {
  id: string;
  number: number;
  status: RunStatus;
  createdAt: string;
  startedAt: string;
  finishedAt: string | null;
  stale: boolean;
  counts: RunCounts;
  progress: number | null;
  tasks: TaskView[];
  zipUrl: string | null;
  zipName: string | null;
  partial: boolean;
  concurrency: number;
}

export interface NodeView {
  key: PipelineNodeKey;
  name: string;
  present: boolean;
  status: NodeStatus;
  statusLabel: string;
  summary: string;
  meta: string;
  done: number;
  total: number;
  failed: number;
  progress: number | null;
}

export interface GraphNodeView {
  id: PipelineNodeKey;
  optional: boolean;
}

export interface GraphEdgeView {
  id: string;
  source: PipelineNodeKey;
  target: PipelineNodeKey;
  active: boolean;
  skipped: boolean;
}

export interface GraphView {
  nodes: GraphNodeView[];
  edges: GraphEdgeView[];
}

export interface OverallView {
  status: NodeStatus;
  label: string;
  hint: string;
  canRun: boolean;
  runDisabledReason: string | null;
  counts: RunCounts;
  progress: number | null;
  stale: boolean;
}

export interface Capabilities {
  ffmpeg: boolean;
  ffprobe: boolean;
  directLinks: boolean;
  platformPages: boolean;
  maxUploadMb: number;
  maxUrlDownloadMb: number;
  linkTimeoutSec: number;
  platformNote: string;
}

export interface ProjectView {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  asset: AssetView | null;
  segments: Segment[];
  validationErrors: ValidationError[];
  nodes: {
    output: OutputConfig | null;
    audio: AudioConfig | null;
  };
  settings: ProjectSettings;
  graph: GraphView;
  nodeViews: NodeView[];
  overall: OverallView;
  currentRun: RunView | null;
  limits: {
    maxSegments: number;
  };
  capabilities: Capabilities;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    validation?: ValidationError[];
  };
}
