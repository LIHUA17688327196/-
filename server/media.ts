import fs from 'node:fs';
import path from 'node:path';
import { buildScaleFilter, runFfmpegWithProgress } from './ffmpeg.js';
import { probeMedia, MediaProbeError, metadataFromProbe, probeJson } from './ffprobe.js';
import { extensionOf, sanitizeDisplayName } from './naming.js';
import type { MediaBinaries } from './binaries.js';
import type { Asset, PreparedAssetInput } from './models.js';

export interface MediaServiceOptions extends MediaBinaries {
  previewTimeoutMs?: number;
}

export class MediaService {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly previewTimeoutMs: number;

  constructor(options: MediaServiceOptions) {
    this.ffmpegPath = options.ffmpegPath;
    this.ffprobePath = options.ffprobePath;
    this.previewTimeoutMs = options.previewTimeoutMs ?? 15 * 60 * 1000;
  }

  async probe(filePath: string): Promise<ReturnType<typeof probeMedia>> {
    return probeMedia(this.ffprobePath, filePath);
  }

  private directPlayable(metadata: Awaited<ReturnType<typeof probeMedia>>): boolean {
    const isMp4Family = metadata.formatName.split(',').map((item) => item.trim()).includes('mp4');
    const isQuickTime = (metadata.majorBrand ?? '').toLowerCase() === 'qt';
    return (
      isMp4Family &&
      !isQuickTime &&
      metadata.videoCodec === 'h264' &&
      (!metadata.hasAudio || metadata.audioCodec === 'aac')
    );
  }

  private async generatePreview(sourcePath: string, previewPath: string, hasAudio: boolean): Promise<void> {
    const args = [
      '-hide_banner',
      '-y',
      '-nostdin',
      '-loglevel',
      'error',
      '-i',
      sourcePath,
      '-map',
      '0:v:0',
    ];
    if (hasAudio) args.push('-map', '0:a:0?');
    args.push(
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-vf',
      buildScaleFilter('720p'),
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '25',
    );
    if (hasAudio) args.push('-c:a', 'aac', '-b:a', '128k');
    else args.push('-an');
    args.push('-movflags', '+faststart', '-f', 'mp4', previewPath);
    try {
      await runFfmpegWithProgress({
        ffmpegPath: this.ffmpegPath,
        args,
        timeoutMs: this.previewTimeoutMs,
      });
      const stat = await fs.promises.stat(previewPath);
      if (!stat.isFile() || stat.size <= 0) throw new Error('预览代理文件为空。');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new MediaProbeError(`无法生成浏览器预览代理：${message}`);
    }
  }

  private async generateThumbnails(
    previewPath: string,
    assetDir: string,
    duration: number,
  ): Promise<string[]> {
    const rate = (12 / Math.max(0.1, duration)).toFixed(6);
    const pattern = path.join(assetDir, 'thumb_%02d.jpg');
    const args = [
      '-hide_banner',
      '-y',
      '-nostdin',
      '-loglevel',
      'error',
      '-i',
      previewPath,
      '-vf',
      `fps=${rate},scale=160:-2`,
      '-frames:v',
      '12',
      '-q:v',
      '5',
      pattern,
    ];
    try {
      await runFfmpegWithProgress({
        ffmpegPath: this.ffmpegPath,
        args,
        timeoutMs: Math.min(this.previewTimeoutMs, 5 * 60 * 1000),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new MediaProbeError(`无法生成时间轴缩略图：${message}`);
    }
    const files = (await fs.promises.readdir(assetDir))
      .filter((name) => /^thumb_\d+\.jpg$/.test(name))
      .sort();
    if (files.length === 0) {
      throw new MediaProbeError('无法生成时间轴缩略图：没有输出任何画面。');
    }
    return files.map((name) => path.join(assetDir, name));
  }

  /** Moves the caller-owned input into a fresh asset directory and builds all previews. */
  async prepareAsset(projectDir: string, input: PreparedAssetInput): Promise<Asset> {
    const assetDir = path.join(projectDir, 'assets', input.assetId);
    await fs.promises.mkdir(assetDir, { recursive: true });
    const extension = extensionOf(input.originalName);
    const safeExtension = /^\.[a-z0-9]{1,8}$/i.test(extension) ? extension : '.media';
    const sourcePath = path.join(assetDir, `source${safeExtension}`);
    let moved = false;
    try {
      await fs.promises.rename(input.inputPath, sourcePath);
      moved = true;
    } catch {
      await fs.promises.copyFile(input.inputPath, sourcePath);
      moved = true;
      await fs.promises.unlink(input.inputPath).catch(() => undefined);
    }
    if (!moved) throw new MediaProbeError('无法保存上传的素材文件。');

    const metadata = await probeMedia(this.ffprobePath, sourcePath);
    let previewPath: string;
    let previewKind: 'original' | 'proxy';
    if (this.directPlayable(metadata)) {
      previewPath = sourcePath;
      previewKind = 'original';
    } else {
      previewPath = path.join(assetDir, 'preview.mp4');
      await this.generatePreview(sourcePath, previewPath, metadata.hasAudio);
      previewKind = 'proxy';
    }
    const thumbnailPaths = await this.generateThumbnails(previewPath, assetDir, metadata.duration);

    return {
      id: input.assetId,
      originalName: sanitizeDisplayName(input.originalName, '未命名视频'),
      sourceType: input.sourceType,
      sourceUrl: input.sourceUrl,
      size: input.size,
      createdAt: new Date().toISOString(),
      metadata,
      dir: assetDir,
      sourcePath,
      previewPath,
      previewKind,
      thumbnailPaths,
    };
  }
}

/** Independent re-probe used by tests and diagnostics. */
export async function inspectFile(ffprobePath: string, filePath: string) {
  const json = await probeJson(ffprobePath, filePath);
  return metadataFromProbe(json);
}
