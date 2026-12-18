import type {
  ArtifactFormat,
  AudioConfig,
  AudioFormat,
  AudioMode,
  BitratePreset,
  ContainerPreset,
  NodeStatus,
  OutputConfig,
  PipelineNodeKey,
  ProjectSettings,
  ResolutionPreset,
  TaskStage,
} from './types.js';

export const MAX_SEGMENTS = 20;

export const FIXED_PREFIX: PipelineNodeKey[] = ['import', 'parse', 'mark'];
export const OPTIONAL_NODE_ORDER: Array<'output' | 'audio'> = ['output', 'audio'];
export const ALL_NODE_KEYS: PipelineNodeKey[] = ['import', 'parse', 'mark', 'output', 'audio', 'export'];

export const NODE_NAMES: Record<PipelineNodeKey, string> = {
  import: '素材导入',
  parse: '解析与预览',
  mark: '标记片段',
  output: '输出规格',
  audio: '提取音频',
  export: '导出交付',
};

export const NODE_STATUS_LABELS: Record<NodeStatus, string> = {
  unconfigured: '未配置',
  ready: '待运行',
  queued: '排队中',
  running: '运行中',
  success: '成功',
  partial_failure: '部分失败',
  failed: '失败',
  skipped: '已跳过',
  stale: '已过期',
};

export const TASK_STAGE_LABELS: Record<TaskStage, string> = {
  queued: '排队中',
  prepare: '准备任务',
  video: '编码视频',
  audio: '提取音频',
  verify: '校验产物',
  done: '完成',
  failed: '失败',
};

export const DEFAULT_SETTINGS: ProjectSettings = {
  concurrency: 2,
  minSegmentDuration: 0.5,
};

export const DEFAULT_OUTPUT_CONFIG: OutputConfig = {
  resolution: 'source',
  bitrate: 'auto',
  container: 'mp4',
};

export const DEFAULT_AUDIO_CONFIG: AudioConfig = {
  mode: 'with-video',
  format: 'mp3',
};

export const RESOLUTION_OPTIONS: Array<{ value: ResolutionPreset; label: string; hint: string }> = [
  { value: 'source', label: '原始', hint: '保持源分辨率' },
  { value: '1080p', label: '1080p', hint: '短边 ≤ 1080' },
  { value: '720p', label: '720p', hint: '短边 ≤ 720' },
  { value: '480p', label: '480p', hint: '短边 ≤ 480' },
];

export const BITRATE_OPTIONS: Array<{ value: BitratePreset; label: string; hint: string }> = [
  { value: 'auto', label: '自动', hint: '合理自动质量' },
  { value: '2', label: '2 Mbps', hint: '轻量交付' },
  { value: '4', label: '4 Mbps', hint: '均衡目标' },
  { value: '8', label: '8 Mbps', hint: '高码率目标' },
];

export const CONTAINER_OPTIONS: Array<{
  value: ContainerPreset;
  label: string;
  codecLine: string;
  extension: string;
}> = [
  { value: 'mp4', label: 'MP4', codecLine: 'H.264 视频 + AAC 128 kbps 音频', extension: 'mp4' },
  { value: 'webm', label: 'WebM', codecLine: 'VP9 视频 + Opus 96 kbps 音频', extension: 'webm' },
];

export const AUDIO_MODE_OPTIONS: Array<{ value: AudioMode; label: string; hint: string }> = [
  { value: 'only', label: '仅提取音频', hint: '只交付音频，输出规格节点跳过' },
  { value: 'with-video', label: '保留视频并额外提取音频', hint: '每个片段同时交付视频和音频' },
];

export const AUDIO_FORMAT_OPTIONS: Array<{
  value: AudioFormat;
  label: string;
  codec: string;
  extension: string;
  mimeType: string;
}> = [
  { value: 'mp3', label: 'MP3 192 kbps', codec: 'mp3', extension: 'mp3', mimeType: 'audio/mpeg' },
  { value: 'm4a', label: 'M4A AAC 192 kbps', codec: 'aac', extension: 'm4a', mimeType: 'audio/mp4' },
  { value: 'wav', label: 'WAV 16-bit PCM', codec: 'pcm_s16le', extension: 'wav', mimeType: 'audio/wav' },
];

export const RESOLUTION_SHORT_SIDE: Record<Exclude<ResolutionPreset, 'source'>, number> = {
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
};

export const ARTIFACT_FORMAT_LABELS: Record<ArtifactFormat, string> = {
  mp4: 'MP4',
  webm: 'WebM',
  mp3: 'MP3',
  m4a: 'M4A',
  wav: 'WAV',
};

export function audioFormatMeta(format: AudioFormat) {
  return AUDIO_FORMAT_OPTIONS.find((item) => item.value === format) ?? AUDIO_FORMAT_OPTIONS[0];
}

export function formatAudioConfig(config: AudioConfig): string {
  const meta = audioFormatMeta(config.format);
  return config.mode === 'only'
    ? `仅提取音频 · ${meta.label}`
    : `保留视频 + 音频 · ${meta.label}`;
}

export function formatOutputConfig(config: OutputConfig): string {
  const resolution = config.resolution === 'source' ? '原始分辨率' : config.resolution;
  const bitrate = config.bitrate === 'auto' ? '自动码率' : `${config.bitrate} Mbps 目标`;
  return `${resolution} · ${bitrate} · ${config.container === 'mp4' ? 'MP4' : 'WebM'}`;
}

export function formatOutputMeta(config: OutputConfig): string {
  const resolution = config.resolution === 'source' ? '原始' : config.resolution;
  const bitrate = config.bitrate === 'auto' ? '自动' : `${config.bitrate} Mbps`;
  return `${resolution} · ${bitrate} · ${config.container === 'mp4' ? 'MP4' : 'WebM'}`;
}

/**
 * The display size the output stage should aim for. Mirrors the FFmpeg scale
 * expression: target the short side, never upscale, always round to even.
 */
export function estimateOutputDimensions(
  width: number,
  height: number,
  resolution: ResolutionPreset,
): { width: number; height: number } {
  const evenFloor = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
  const evenRound = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  if (resolution === 'source') {
    return { width: evenFloor(width), height: evenFloor(height) };
  }
  const target = RESOLUTION_SHORT_SIDE[resolution];
  if (width >= height) {
    const nextHeight = evenFloor(Math.min(height, target));
    return { width: evenRound((nextHeight * width) / height), height: nextHeight };
  }
  const nextWidth = evenFloor(Math.min(width, target));
  return { width: nextWidth, height: evenRound((nextWidth * height) / width) };
}
