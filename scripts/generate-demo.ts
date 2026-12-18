import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveBinaries } from '../server/binaries.js';

const output = path.resolve('examples', 'demo.mp4');
fs.mkdirSync(path.dirname(output), { recursive: true });
const binaries = resolveBinaries();
const args = [
  '-hide_banner',
  '-y',
  '-loglevel',
  'error',
  '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=15',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=15',
  '-c:v', 'libx264',
  '-preset', 'veryfast',
  '-crf', '23',
  '-pix_fmt', 'yuv420p',
  '-c:a', 'aac',
  '-b:a', '128k',
  '-shortest',
  '-movflags', '+faststart',
  output,
];
const result = spawnSync(binaries.ffmpegPath, args, { encoding: 'utf8', windowsHide: true });
if (result.status !== 0) {
  console.error(result.stderr);
  process.exit(1);
}
const stat = fs.statSync(output);
console.log(`已生成可演示素材: ${output} (${(stat.size / 1024 / 1024).toFixed(2)} MB, 15 秒 · 1280×720 · 30 fps · H.264/AAC)`);
console.log('它是一段由 FFmpeg 生成的测试图样视频，不是伪造输出；上传后所有交付物都由真实处理得到。');
