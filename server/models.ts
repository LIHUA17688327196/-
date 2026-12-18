import type {
  ArtifactFormat,
  ArtifactKind,
  AssetView,
  AudioConfig,
  MediaMetadata,
  OutputConfig,
  OutputPlanItem,
  ProjectSettings,
  RunStatus,
  Segment,
  TaskFailure,
  TaskStage,
  TaskStatus,
} from '../shared/types.js';

export interface Asset extends Omit<AssetView, 'previewUrl' | 'thumbnailUrls'> {
  dir: string;
  sourcePath: string;
  previewPath: string;
  thumbnailPaths: string[];
}

export interface StoredArtifact {
  id: string;
  kind: ArtifactKind;
  format: ArtifactFormat;
  mimeType: string;
  filename: string;
  path: string;
  size: number;
  duration: number;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
}

export interface Task {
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
  artifacts: StoredArtifact[];
  outputs: OutputPlanItem[];
}

export interface RunConfig {
  sourcePath: string;
  sourceOriginalName: string;
  sourceHasAudio: boolean;
  sourceMetadata: MediaMetadata;
  output: OutputConfig | null;
  audio: AudioConfig | null;
  concurrency: number;
}

export interface Run {
  id: string;
  number: number;
  status: RunStatus;
  createdAt: string;
  startedAt: string;
  finishedAt: string | null;
  configSignature: string;
  config: RunConfig;
  tasks: Task[];
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: number;
  revision: number;
  dir: string;
  asset: Asset | null;
  segments: Segment[];
  segmentSeq: number;
  nodes: {
    output: OutputConfig | null;
    audio: AudioConfig | null;
  };
  settings: ProjectSettings;
  currentRun: Run | null;
  runSeq: number;
}

export interface TaskProgressPatch {
  stage?: TaskStage;
  stageLabel?: string;
  progress?: number | null;
  artifacts?: StoredArtifact[];
}

export interface TaskExecutionContext {
  projectId: string;
  projectDir: string;
  run: Run;
  task: Task;
  sourcePath: string;
  outputDir: string;
  report: (patch: TaskProgressPatch) => void;
}

export type TaskExecutor = (context: TaskExecutionContext) => Promise<StoredArtifact[]>;

export interface PreparedAssetInput {
  assetId: string;
  /** A temporary file owned by the caller; moved into the asset directory on success. */
  inputPath: string;
  originalName: string;
  sourceType: 'upload' | 'url';
  sourceUrl: string | null;
  size: number;
}
