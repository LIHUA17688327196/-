import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.js';
import { resolveBinaries, verifyBinaries } from './binaries.js';

async function main(): Promise<void> {
  const binaries = resolveBinaries();
  let versions;
  try {
    versions = await verifyBinaries(binaries);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
    return;
  }
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? '127.0.0.1';
  const built = await buildApp({ binaries });
  await built.app.listen({ port, host });
  const webIndex = path.resolve(process.cwd(), 'dist', 'web', 'index.html');
  console.log('网页随心 · 本地节点式视频批处理');
  console.log(`  ${versions.ffmpegVersion}`);
  console.log(`  ${versions.ffprobeVersion}`);
  console.log(`  应用地址: http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`);
  if (!fs.existsSync(webIndex)) {
    console.log('  提示: 尚未找到 dist/web，生产模式请先运行 npm run build；开发模式请同时运行 Vite。');
  }
  console.log(`  临时数据目录: ${built.store.dataDir}`);
  const shutdown = async () => {
    try {
      await built.app.close();
    } finally {
      process.exit(0);
    }
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

main().catch((error) => {
  console.error('服务启动失败:', error);
  process.exit(1);
});
