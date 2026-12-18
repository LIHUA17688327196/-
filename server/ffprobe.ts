import { spawn } from 'node:child_process';
import type { MediaMetadata } from '../shared/types.js';

export class MediaProbeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaProbeError';
  }
}

export interface ProbeStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  bit_rate?: string;
  pix_fmt?: string;
  sample_rate?: string;
  channels?: number;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number | string; side_data_type?: string }>;
}

export interface ProbeJson {
  streams?: ProbeStream[];
  format?: {
    filename?: string;
    format_name?: string;
    format_long_name?: string;
    duration?: string;
    bit_rate?: string;
    size?: string;
    tags?: Record<string, string>;
  };
}

export function spawnCapture(
  command: string,
  args: string[],
  options: { timeoutMs?: number; maxOutputBytes?: number } = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxOutputBytes = options.maxOutputBytes ?? 8 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(new MediaProbeError(`无法启动 ${command}：${(error as Error).message}`));
      return;
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new MediaProbeError('媒体探测超时，未能读取文件信息。'));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (Buffer.byteLength(stdout) < maxOutputBytes) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (Buffer.byteLength(stderr) < maxOutputBytes) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new MediaProbeError(`无法启动媒体探测工具：${error.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const detail = stderr.trim().split(/\r?\n/).filter(Boolean).pop();
        reject(new MediaProbeError(detail ? `无法读取媒体信息：${detail}` : `无法读取媒体信息（ffprobe 退出码 ${code}）。`));
        return;
      }
      resolve({ stdout, stderr, code: code ?? 0 });
    });
  });
}

export async function probeJson(ffprobePath: string, filePath: string, timeoutMs = 25_000): Promise<ProbeJson> {
  const result = await spawnCapture(
    ffprobePath,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeoutMs },
  );
  try {
    return JSON.parse(result.stdout) as ProbeJson;
  } catch {
    throw new MediaProbeError('媒体探测返回了无法解析的结果。');
  }
}

export function parseRational(value: string | undefined): number {
  if (!value) return 0;
  const [numeratorRaw, denominatorRaw] = value.split('/');
  const numerator = Number(numeratorRaw);
  const denominator = denominatorRaw === undefined ? 1 : Number(denominatorRaw);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return 0;
  return numerator / denominator;
}

function normalizeRotation(value: number): number {
  const normalized = Math.round(value) % 360;
  return normalized < 0 ? normalized + 360 : normalized;
}

export function metadataFromProbe(data: ProbeJson): MediaMetadata {
  const streams = data.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  if (!video) {
    throw new MediaProbeError('文件中没有可用的视频轨道，请选择包含画面的视频文件。');
  }
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const format = data.format ?? {};
  const durationCandidate = Number(format.duration ?? video.duration ?? audio?.duration ?? 0);
  const duration = Number.isFinite(durationCandidate) ? durationCandidate : 0;
  if (!(duration > 0)) {
    throw new MediaProbeError('无法读取有效的视频时长，文件可能已损坏。');
  }
  const sourceWidth = Number(video.width ?? 0);
  const sourceHeight = Number(video.height ?? 0);
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) {
    throw new MediaProbeError('无法读取有效的视频分辨率，文件可能已损坏。');
  }

  let rotationValue = 0;
  const sideRotation = video.side_data_list?.find((item) => item.rotation !== undefined)?.rotation;
  if (sideRotation !== undefined) rotationValue = Number(sideRotation);
  else if (video.tags?.rotate !== undefined) rotationValue = Number(video.tags.rotate);
  if (!Number.isFinite(rotationValue)) rotationValue = 0;
  const rotation = normalizeRotation(rotationValue);
  const swap = rotation === 90 || rotation === 270;
  const avgFps = parseRational(video.avg_frame_rate);
  const realFps = parseRational(video.r_frame_rate);
  const fps = avgFps > 0.001 ? avgFps : realFps > 0.001 ? realFps : 0;
  const formatName = format.format_name ?? '';
  const formatNames = formatName.split(',').map((part) => part.trim().toLowerCase());
  let container: string;
  if (formatNames.includes('mp4')) container = 'MP4';
  else if (formatNames.includes('webm') || formatNames.includes('matroska')) container = 'Matroska / WebM';
  else if (formatNames.includes('mpeg')) container = 'MPEG';
  else if (formatNames.includes('avi')) container = 'AVI';
  else container = format.format_long_name ?? formatName ?? 'unknown';
  const bitRateValue = Number(format.bit_rate ?? video.bit_rate ?? NaN);

  return {
    duration: Math.round(duration * 1_000_000) / 1_000_000,
    width: swap ? sourceHeight : sourceWidth,
    height: swap ? sourceWidth : sourceHeight,
    sourceWidth,
    sourceHeight,
    rotation,
    fps: Math.round(fps * 1000) / 1000,
    videoCodec: video.codec_name ?? 'unknown',
    audioCodec: audio?.codec_name ?? null,
    hasAudio: Boolean(audio),
    bitRate: Number.isFinite(bitRateValue) && bitRateValue > 0 ? bitRateValue : null,
    pixelFormat: video.pix_fmt ?? null,
    container,
    formatName,
    majorBrand: format.tags?.major_brand?.trim() ?? null,
  };
}

export async function probeMedia(ffprobePath: string, filePath: string, timeoutMs = 25_000): Promise<MediaMetadata> {
  const data = await probeJson(ffprobePath, filePath, timeoutMs);
  return metadataFromProbe(data);
}
