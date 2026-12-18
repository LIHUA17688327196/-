import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveBinaries } from '../../server/binaries.js';

export const FIXTURE_DIR = path.resolve('.tmp', 'test-fixtures');
const STAMP = path.join(FIXTURE_DIR, '.complete-v4');

export interface FixturePaths {
  main: string;
  long: string;
  color: string;
  vertical: string;
  noaudio: string;
  rotated: string;
}

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`fixture command failed (${result.status}): ${result.stderr?.slice(-2000)}`);
  }
}

export function ensureAllFixtures(): FixturePaths {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  const paths: FixturePaths = {
    main: path.join(FIXTURE_DIR, 'main-1080.mp4'),
    long: path.join(FIXTURE_DIR, 'long-1080.mp4'),
    color: path.join(FIXTURE_DIR, 'color-640.mp4'),
    vertical: path.join(FIXTURE_DIR, 'vertical-360.mp4'),
    noaudio: path.join(FIXTURE_DIR, 'noaudio-320.mp4'),
    rotated: path.join(FIXTURE_DIR, 'rotated-90.mp4'),
  };
  if (fs.existsSync(STAMP) && Object.values(paths).every((file) => fs.existsSync(file) && fs.statSync(file).size > 0)) {
    return paths;
  }
  fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  const binaries = resolveBinaries();
  const ffmpeg = binaries.ffmpegPath;

  // 1080p H.264/AAC with motion for resolution scaling and spec tests.
  run(ffmpeg, [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=6',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart',
    paths.main,
  ]);

  // Longer 1080p source for observing real queueing and multiple progress updates.
  run(ffmpeg, [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=14',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=14',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart',
    paths.long,
  ]);

  // Four solid-color 2-second bands for verifying the exact source interval.
  run(ffmpeg, [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'color=c=lime:s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'color=c=yellow:s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=8',
    '-filter_complex', '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0,format=yuv420p[v]',
    '-map', '[v]', '-map', '4:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart',
    paths.color,
  ]);

  run(ffmpeg, [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart',
    paths.vertical,
  ]);

  run(ffmpeg, [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=1.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p', '-an',
    paths.noaudio,
  ]);

  const landscape = path.join(FIXTURE_DIR, 'landscape-base.mp4');
  run(ffmpeg, [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '24', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', landscape,
  ]);
  run(ffmpeg, [
    '-hide_banner', '-y', '-loglevel', 'error', '-i', landscape,
    '-c', 'copy', '-metadata:s:v:0', 'rotate=90', paths.rotated,
  ]);
  fs.unlinkSync(landscape);
  fs.writeFileSync(STAMP, new Date().toISOString());
  return paths;
}

export function fixturePaths(): FixturePaths {
  return ensureAllFixtures();
}
