import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import ffprobeStatic from 'ffprobe-static';
import { spawnCapture } from './ffprobe.js';

export interface MediaBinaries {
  ffmpegPath: string;
  ffprobePath: string;
}

export function resolveBinaries(env: NodeJS.ProcessEnv = process.env): MediaBinaries {
  return {
    ffmpegPath: env.FFMPEG_PATH?.trim() || ffmpegInstaller.path,
    ffprobePath: env.FFPROBE_PATH?.trim() || ffprobeStatic.path,
  };
}

export const INSTALL_HINTS = [
  '未找到可用的 FFmpeg / FFprobe，网页随心无法启动。',
  '修复方式（任选其一）：',
  '1) 重新执行 npm install，使用随项目安装的 @ffmpeg-installer/ffmpeg 与 ffprobe-static；',
  '2) 安装系统 FFmpeg（Windows: winget install Gyan.FFmpeg；macOS: brew install ffmpeg；Ubuntu: sudo apt install ffmpeg），并确保 ffmpeg / ffprobe 在 PATH 中；',
  '3) 通过环境变量 FFMPEG_PATH 与 FFPROBE_PATH 指向两个可执行文件的完整路径。',
  '安装后运行 ffmpeg -version 与 ffprobe -version 确认。',
].join('\n');

export interface BinaryVersions {
  ffmpegVersion: string;
  ffprobeVersion: string;
}

export async function verifyBinaries(binaries: MediaBinaries): Promise<BinaryVersions> {
  const checks: Array<{ label: string; command: string }> = [
    { label: 'FFmpeg', command: binaries.ffmpegPath },
    { label: 'FFprobe', command: binaries.ffprobePath },
  ];
  const versions: string[] = [];
  for (const check of checks) {
    try {
      const result = await spawnCapture(check.command, ['-version'], { timeoutMs: 8000, maxOutputBytes: 128 * 1024 });
      const firstLine = result.stdout.split(/\r?\n/)[0]?.trim() || `${check.label} version unknown`;
      versions.push(firstLine);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`${check.label} 不可用：${detail}\n${INSTALL_HINTS}`);
    }
  }
  return { ffmpegVersion: versions[0], ffprobeVersion: versions[1] };
}
