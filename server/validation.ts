import {
  AUDIO_FORMAT_OPTIONS,
  BITRATE_OPTIONS,
  CONTAINER_OPTIONS,
  MAX_SEGMENTS,
  RESOLUTION_OPTIONS,
} from '../shared/pipeline.js';
import type { OutputConfig, ValidationError } from '../shared/types.js';
import type { Project } from './models.js';

const EPSILON = 1e-6;

function hashString(input: string): string {
  // FNV-1a 64-bit, encoded as hex. Used only for equality/staleness detection.
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const bytes = new TextEncoder().encode(input);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * The inputs that determine what a run produces. Concurrency affects order,
 * not artifact bytes; project name never invalidates a finished delivery.
 */
export function computeConfigSignature(project: Project): string {
  const payload = {
    assetId: project.asset?.id ?? null,
    segments: project.segments.map((segment) => ({
      name: segment.name,
      start: segment.start,
      end: segment.end,
    })),
    output: project.nodes.output,
    audio: project.nodes.audio,
    minSegmentDuration: project.settings.minSegmentDuration,
  };
  return hashString(JSON.stringify(payload));
}

export function validateOutputConfig(config: OutputConfig | null): string[] {
  if (!config) return [];
  const problems: string[] = [];
  if (!RESOLUTION_OPTIONS.some((option) => option.value === config.resolution)) {
    problems.push('输出规格中的分辨率不在允许范围内。');
  }
  if (!BITRATE_OPTIONS.some((option) => option.value === config.bitrate)) {
    problems.push('输出规格中的视频码率不在允许范围内。');
  }
  if (!CONTAINER_OPTIONS.some((option) => option.value === config.container)) {
    problems.push('输出规格中的容器与编码不在允许范围内。');
  }
  return problems;
}

export function validateProject(project: Project): ValidationError[] {
  const errors: ValidationError[] = [];
  const asset = project.asset;

  if (!asset) {
    errors.push({
      node: 'import',
      field: 'asset',
      code: 'asset-missing',
      message: '请先导入一段本地视频（或解析可用的视频直链）。',
    });
  }

  if (!Number.isInteger(project.settings.concurrency) || project.settings.concurrency < 1 || project.settings.concurrency > 4) {
    errors.push({
      node: 'mark',
      field: 'settings.concurrency',
      code: 'invalid-concurrency',
      message: '并发数需为 1–4 之间的整数。',
    });
  }
  if (
    !Number.isFinite(project.settings.minSegmentDuration) ||
    project.settings.minSegmentDuration < 0.1 ||
    project.settings.minSegmentDuration > 30
  ) {
    errors.push({
      node: 'mark',
      field: 'settings.minSegmentDuration',
      code: 'invalid-min-duration',
      message: '最小时长需设置在 0.1–30 秒之间。',
    });
  }

  if (asset) {
    const duration = asset.metadata.duration;
    const minDuration = project.settings.minSegmentDuration;
    const segments = project.segments;

    if (segments.length === 0) {
      errors.push({
        node: 'mark',
        field: 'segments',
        code: 'segments-empty',
        message: '还没有片段：请在时间轴上标记至少一个区间。',
      });
    }
    if (segments.length > MAX_SEGMENTS) {
      errors.push({
        node: 'mark',
        field: 'segments',
        code: 'segments-limit',
        message: `一次最多标记 ${MAX_SEGMENTS} 个区间，当前有 ${segments.length} 个。`,
      });
    }

    segments.forEach((segment, index) => {
      const order = String(index + 1).padStart(2, '0');
      if (!segment.name.trim()) {
        errors.push({
          node: 'mark',
          segmentId: segment.id,
          field: 'name',
          code: 'segment-name-empty',
          message: `片段 ${order} 的名称不能为空。`,
        });
      } else if (Array.from(segment.name).length > 60) {
        errors.push({
          node: 'mark',
          segmentId: segment.id,
          field: 'name',
          code: 'segment-name-long',
          message: `片段 ${order} 的名称不能超过 60 个字符。`,
        });
      }

      if (!Number.isFinite(segment.start) || !Number.isFinite(segment.end)) {
        errors.push({
          node: 'mark',
          segmentId: segment.id,
          field: 'time',
          code: 'segment-time-nan',
          message: `片段 ${order} 的起止时间必须是有效数字。`,
        });
        return;
      }
      if (segment.start < -EPSILON) {
        errors.push({
          node: 'mark',
          segmentId: segment.id,
          field: 'start',
          code: 'segment-start-negative',
          message: `片段 ${order} 的入点不能早于 0 秒。`,
        });
      }
      if (segment.end > duration + 0.001) {
        errors.push({
          node: 'mark',
          segmentId: segment.id,
          field: 'end',
          code: 'segment-end-beyond-media',
          message: `片段 ${order} 的出点超出素材时长（${duration.toFixed(2)} 秒）。`,
        });
      }
      if (segment.end <= segment.start + EPSILON) {
        errors.push({
          node: 'mark',
          segmentId: segment.id,
          field: 'time',
          code: 'segment-empty',
          message: `片段 ${order} 的入点必须早于出点。`,
        });
        return;
      }
      const length = segment.end - segment.start;
      if (length + EPSILON < minDuration) {
        errors.push({
          node: 'mark',
          segmentId: segment.id,
          field: 'time',
          code: 'segment-too-short',
          message: `片段 ${order} 只有 ${length.toFixed(2)} 秒，少于最小时长 ${minDuration.toFixed(2)} 秒。`,
        });
      }
    });

    for (let i = 0; i < segments.length; i += 1) {
      for (let j = i + 1; j < segments.length; j += 1) {
        const a = segments[i];
        const b = segments[j];
        if (a.start + EPSILON < b.end && b.start + EPSILON < a.end) {
          errors.push({
            node: 'mark',
            segmentId: a.id,
            field: 'time',
            code: 'segments-overlap',
            message: `片段 ${String(i + 1).padStart(2, '0')} 与「${b.name.trim() || `片段 ${String(j + 1).padStart(2, '0')}`}」的时间区间重叠。`,
          });
          errors.push({
            node: 'mark',
            segmentId: b.id,
            field: 'time',
            code: 'segments-overlap',
            message: `片段 ${String(j + 1).padStart(2, '0')} 与「${a.name.trim() || `片段 ${String(i + 1).padStart(2, '0')}`}」的时间区间重叠。`,
          });
        }
      }
    }
  }

  if (project.nodes.output) {
    for (const problem of validateOutputConfig(project.nodes.output)) {
      errors.push({ node: 'output', field: 'config', code: 'output-invalid', message: problem });
    }
  }

  if (project.nodes.audio) {
    if (!AUDIO_FORMAT_OPTIONS.some((option) => option.value === project.nodes.audio?.format)) {
      errors.push({
        node: 'audio',
        field: 'format',
        code: 'audio-invalid-format',
        message: '提取音频的格式不在允许范围内。',
      });
    }
    if (project.nodes.audio.mode !== 'only' && project.nodes.audio.mode !== 'with-video') {
      errors.push({
        node: 'audio',
        field: 'mode',
        code: 'audio-invalid-mode',
        message: '提取音频的模式不在允许范围内。',
      });
    }
    if (asset && !asset.metadata.hasAudio) {
      errors.push({
        node: 'audio',
        field: 'asset',
        code: 'source-no-audio',
        message: '源素材没有音轨，无法使用「提取音频」。请移除该节点或更换带音轨的素材。',
      });
    }
  }

  return errors;
}

export function firstErrorForNode(errors: ValidationError[], node: string): ValidationError | undefined {
  return errors.find((error) => error.node === node);
}
