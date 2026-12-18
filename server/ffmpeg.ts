import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  AUDIO_FORMAT_OPTIONS,
  DEFAULT_OUTPUT_CONFIG,
  RESOLUTION_SHORT_SIDE,
} from '../shared/pipeline.js';
import { formatCodec } from '../shared/format.js';
import type {
  ArtifactFormat,
  ArtifactKind,
  AudioConfig,
  MediaMetadata,
  OutputConfig,
  OutputPlanItem,
  ResolutionPreset,
} from '../shared/types.js';
import { shortId } from './ids.js';
import { buildArtifactFilename } from './naming.js';
import { probeJson } from './ffprobe.js';
import { effectiveOutputConfig } from './plan.js';
import type { Run, StoredArtifact, Task } from './models.js';

export const MIME_TYPES: Record<ArtifactFormat, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
};

export const ARTIFACT_EXTENSIONS: Record<ArtifactFormat, string> = {
  mp4: 'mp4',
  webm: 'webm',
  mp3: 'mp3',
  m4a: 'm4a',
  wav: 'wav',
};

/**
 * Scale after FFmpeg's automatic rotation. The target is the short side:
 * landscape limits height, portrait limits width; -2 preserves aspect ratio and
 * rounds to an even value. Target is floored to even before use, and min()
 * guarantees we never upscale.
 */
export function buildScaleFilter(resolution: ResolutionPreset): string {
  if (resolution === 'source') {
    return 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  }
  const target = RESOLUTION_SHORT_SIDE[resolution];
  return `scale=w='if(gte(iw,ih),-2,2*floor(min(iw,${target})/2))':h='if(gte(iw,ih),2*floor(min(ih,${target})/2),-2)'`;
}

export function buildVideoArgs(options: {
  sourcePath: string;
  start: number;
  duration: number;
  config: OutputConfig;
  hasAudio: boolean;
  outputPath: string;
}): string[] {
  const { sourcePath, start, duration, config, hasAudio, outputPath } = options;
  const args: string[] = [
    '-hide_banner',
    '-y',
    '-nostdin',
    '-loglevel',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    '-ss',
    start.toFixed(6),
    '-i',
    sourcePath,
    '-t',
    duration.toFixed(6),
    '-map',
    '0:v:0',
  ];
  if (hasAudio) args.push('-map', '0:a:0?');
  args.push('-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1');
  args.push('-vf', buildScaleFilter(config.resolution), '-pix_fmt', 'yuv420p');
  const targetBitrate = config.bitrate === 'auto' ? null : `${config.bitrate}M`;

  if (config.container === 'mp4') {
    args.push('-c:v', 'libx264', '-preset', 'veryfast');
    if (targetBitrate) {
      args.push('-b:v', targetBitrate, '-maxrate', `${Number(config.bitrate) * 1.2}M`, '-bufsize', `${Number(config.bitrate) * 2}M`);
    } else {
      args.push('-crf', '21');
    }
    if (hasAudio) args.push('-c:a', 'aac', '-b:a', '128k');
    else args.push('-an');
    args.push('-movflags', '+faststart', '-f', 'mp4');
  } else {
    args.push('-c:v', 'libvpx-vp9', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '3');
    if (targetBitrate) {
      args.push('-b:v', targetBitrate, '-maxrate', `${Number(config.bitrate) * 1.2}M`, '-bufsize', `${Number(config.bitrate) * 2}M`);
    } else {
      args.push('-b:v', '0', '-crf', '32');
    }
    if (hasAudio) args.push('-c:a', 'libopus', '-b:a', '96k');
    else args.push('-an');
    args.push('-f', 'webm');
  }
  args.push(outputPath);
  return args;
}

export function buildAudioArgs(options: {
  sourcePath: string;
  start: number;
  duration: number;
  format: AudioConfig['format'];
  outputPath: string;
}): string[] {
  const { sourcePath, start, duration, format, outputPath } = options;
  const args: string[] = [
    '-hide_banner',
    '-y',
    '-nostdin',
    '-loglevel',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    '-ss',
    start.toFixed(6),
    '-i',
    sourcePath,
    '-t',
    duration.toFixed(6),
    '-vn',
    '-map',
    '0:a:0',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
  ];
  if (format === 'mp3') {
    args.push('-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3');
  } else if (format === 'm4a') {
    args.push('-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'ipod');
  } else {
    args.push('-c:a', 'pcm_s16le', '-f', 'wav');
  }
  args.push(outputPath);
  return args;
}

export interface FfmpegProgressResult {
  stderr: string;
}

export function runFfmpegWithProgress(options: {
  ffmpegPath: string;
  args: string[];
  onProgress?: (mediaSeconds: number) => void;
  timeoutMs?: number;
}): Promise<FfmpegProgressResult> {
  const { ffmpegPath, args, onProgress, timeoutMs = 30 * 60 * 1000 } = options;
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderr = '';
    let stdoutRemainder = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(new Error(`无法启动 FFmpeg：${(error as Error).message}`));
      return;
    }

    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, timeoutMs);

    let blockTimeUs: number | null = null;

    const flushProgress = () => {
      if (blockTimeUs !== null && onProgress) {
        onProgress(Math.max(0, blockTimeUs / 1_000_000));
      }
      blockTimeUs = null;
    };

    const consumeLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const match = /^(out_time_us|out_time_ms|out_time)=(.+)$/.exec(trimmed);
      if (match) {
        if (match[1] === 'out_time') {
          const timeMatch = /^(-?)(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(match[2]);
          if (timeMatch) {
            const seconds = Number(timeMatch[2]) * 3600 + Number(timeMatch[3]) * 60 + Number(timeMatch[4]);
            blockTimeUs = (timeMatch[1] === '-' ? -seconds : seconds) * 1_000_000;
          }
        } else {
          const numeric = Number(match[2]);
          if (Number.isFinite(numeric)) blockTimeUs = numeric;
        }
        return;
      }
      if (trimmed === 'progress=continue' || trimmed === 'progress=end') flushProgress();
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutRemainder += chunk.toString('utf8');
      const lines = stdoutRemainder.split(/\r?\n/);
      stdoutRemainder = lines.pop() ?? '';
      for (const line of lines) consumeLine(line);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 16_000) stderr = stderr.slice(-16_000);
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`无法启动 FFmpeg：${error.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stdoutRemainder.trim()) consumeLine(stdoutRemainder);
      if (timedOut) {
        reject(new Error('FFmpeg 处理超时，任务已终止。'));
      } else if (code !== 0) {
        reject(new Error(extractFfmpegMessage(stderr, code ?? -1)));
      } else {
        resolve({ stderr });
      }
    });
  });
}

export function extractFfmpegMessage(stderr: string, code: number): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines.length > 0 ? lines[lines.length - 1] : '';
  const suffix = last ? `：${last.slice(0, 240)}` : '';
  return `FFmpeg 处理失败（退出码 ${code}）${suffix}`;
}

export function phaseLabelFor(item: OutputPlanItem, metadata: MediaMetadata): string {
  if (item.kind === 'audio') {
    const audioLabel = AUDIO_FORMAT_OPTIONS.find((option) => option.value === item.format)?.label ?? item.format;
    return `提取音频 · ${audioLabel}`;
  }
  if (item.format === 'webm') return '编码视频 · VP9 / Opus';
  return metadata.hasAudio ? '编码视频 · H.264 / AAC' : '编码视频 · H.264（无音轨）';
}

function normalizeVideoCodec(format: ArtifactFormat): string {
  return format === 'webm' ? 'vp9' : 'h264';
}

function normalizeVideoAudioCodec(format: ArtifactFormat): string {
  return format === 'webm' ? 'opus' : 'aac';
}

function expectedAudioCodec(format: ArtifactFormat): string {
  const meta = AUDIO_FORMAT_OPTIONS.find((option) => option.value === format);
  return meta?.codec ?? 'mp3';
}

function verifyContainer(format: ArtifactFormat, formatName: string): boolean {
  const names = formatName.split(',').map((name) => name.trim().toLowerCase());
  if (format === 'mp4') return names.includes('mp4');
  if (format === 'webm') return names.includes('webm');
  if (format === 'mp3') return names.includes('mp3');
  if (format === 'm4a') return names.includes('mp4') || names.includes('m4a');
  return names.includes('wav');
}

export function strictNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function verifyArtifact(options: {
  ffprobePath: string;
  artifactPath: string;
  filename: string;
  item: OutputPlanItem;
  task: Task;
  run: Run;
}): Promise<StoredArtifact> {
  const { ffprobePath, artifactPath, filename, item, task, run } = options;
  let stat;
  try {
    stat = await fs.promises.stat(artifactPath);
  } catch {
    throw new Error(`产物校验失败：找不到输出文件「${filename}」。`);
  }
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error(`产物校验失败：「${filename}」为空文件或不是普通文件。`);
  }

  let data;
  try {
    data = await probeJson(ffprobePath, artifactPath);
  } catch (error) {
    throw new Error(`产物校验失败：ffprobe 无法读取「${filename}」：${(error as Error).message}`);
  }
  const streams = data.streams ?? [];
  const format = data.format ?? {};
  const formatName = format.format_name ?? '';
  if (!verifyContainer(item.format, formatName)) {
    throw new Error(`产物校验失败：「${filename}」的封装与预期 ${item.format.toUpperCase()} 不符。`);
  }
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');

  if (item.kind === 'video') {
    const wantedVideo = normalizeVideoCodec(item.format);
    if (!video) throw new Error(`产物校验失败：「${filename}」不包含视频流。`);
    if (video.codec_name !== wantedVideo) {
      throw new Error(`产物校验失败：「${filename}」的视频编码为 ${formatCodec(video.codec_name)}，预期 ${formatCodec(wantedVideo)}。`);
    }
    if (run.config.sourceHasAudio) {
      const wantedAudio = normalizeVideoAudioCodec(item.format);
      if (!audio) throw new Error(`产物校验失败：「${filename}」缺少预期的音频流。`);
      if (audio.codec_name !== wantedAudio) {
        throw new Error(`产物校验失败：「${filename}」的音频编码为 ${formatCodec(audio.codec_name)}，预期 ${formatCodec(wantedAudio)}。`);
      }
    } else if (audio) {
      throw new Error(`产物校验失败：「${filename}」来自无音轨素材，但输出了多余的音频流。`);
    }
    const width = strictNumber(video.width);
    const height = strictNumber(video.height);
    if (width <= 0 || height <= 0 || width % 2 !== 0 || height % 2 !== 0) {
      throw new Error(`产物校验失败：「${filename}」的分辨率无效或不是偶数。`);
    }
    const outputConfig = effectiveOutputConfig(run.config.output ?? DEFAULT_OUTPUT_CONFIG);
    const targetShort = outputConfig.resolution === 'source' ? null : RESOLUTION_SHORT_SIDE[outputConfig.resolution];
    const sourceMeta = run.config.sourceMetadata;
    if (width > sourceMeta.width + 1 || height > sourceMeta.height + 1) {
      throw new Error(`产物校验失败：「${filename}」被异常放大，超出了源分辨率。`);
    }
    if (targetShort !== null && Math.min(width, height) > targetShort + 1) {
      throw new Error(`产物校验失败：「${filename}」的短边超过了目标 ${targetShort}px。`);
    }
  } else {
    if (video) throw new Error(`产物校验失败：「${filename}」应仅为音频，却包含视频流。`);
    if (!audio) throw new Error(`产物校验失败：「${filename}」不包含音频流。`);
    const wanted = expectedAudioCodec(item.format);
    if (audio.codec_name !== wanted) {
      throw new Error(`产物校验失败：「${filename}」的音频编码为 ${formatCodec(audio.codec_name)}，预期 ${formatCodec(wanted)}。`);
    }
  }

  const duration = strictNumber(format.duration ?? video?.duration ?? audio?.duration);
  if (!(duration > 0)) throw new Error(`产物校验失败：无法读取「${filename}」的有效时长。`);
  const fps = Number(run.config.sourceMetadata.fps) || 0;
  const tolerance = item.kind === 'audio' ? 0.22 : Math.max(0.13, (fps > 0 ? 2 / fps : 0.1) + 0.05);
  if (Math.abs(duration - task.duration) > tolerance) {
    throw new Error(
      `产物校验失败：「${filename}」的时长 ${duration.toFixed(2)} 秒与目标 ${task.duration.toFixed(2)} 秒偏差过大。`,
    );
  }

  return {
    id: shortId('f'),
    kind: item.kind,
    format: item.format,
    mimeType: MIME_TYPES[item.format],
    filename,
    path: artifactPath,
    size: stat.size,
    duration: Math.round(duration * 1000) / 1000,
    width: item.kind === 'video' ? strictNumber(video?.width) : null,
    height: item.kind === 'video' ? strictNumber(video?.height) : null,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
  };
}

export interface PhasePlanEntry extends OutputPlanItem {
  label: string;
}

export function planEntriesForTask(run: Run, task: Task): PhasePlanEntry[] {
  return task.outputs.map((item) => ({ ...item, label: phaseLabelFor(item, run.config.sourceMetadata) }));
}

export function artifactFilenameForTask(run: Run, task: Task, kind: ArtifactKind, format: ArtifactFormat): string {
  return buildArtifactFilename({
    sourceOriginalName: run.config.sourceOriginalName,
    index: task.order,
    segmentName: task.segmentName,
    kind,
    format,
  });
}

export function artifactPathForTask(outputDir: string, kind: ArtifactKind, format: ArtifactFormat): string {
  return path.join(outputDir, `${shortId(kind === 'video' ? 'v' : 'a')}.${ARTIFACT_EXTENSIONS[format]}`);
}

export function buildTaskProgress(options: {
  phaseIndex: number;
  phaseCount: number;
  fraction: number;
}): number {
  const { phaseIndex, phaseCount, fraction } = options;
  const encodeSpan = 96 / phaseCount;
  const clamped = Math.min(1, Math.max(0, fraction));
  return Math.min(96, Math.round(phaseIndex * encodeSpan + clamped * encodeSpan));
}


