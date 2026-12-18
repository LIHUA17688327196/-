/**
 * Dedicated Playwright server. Production code never imports this file.
 * It serves the built frontend and wraps the REAL executor with a tiny failure
 * test double so the retry path can be exercised end to end on demand.
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.js';
import { resolveBinaries, verifyBinaries } from './binaries.js';
import { createFfmpegExecutor } from './executor.js';
import type { TaskExecutor } from './models.js';

interface FailureControl {
  remaining: number;
  order: number;
}

const failureControl: FailureControl = { remaining: 0, order: 2 };
const executionLog: Array<{ runId: string; taskId: string; order: number; attempt: number }> = [];

async function main(): Promise<void> {
  const binaries = resolveBinaries();
  await verifyBinaries(binaries);
  const dataDir = path.resolve(process.env.E2E_DATA_DIR ?? '.tmp/e2e-data');
  fs.rmSync(dataDir, { recursive: true, force: true });

  const realExecutor = createFfmpegExecutor(binaries);
  const executor: TaskExecutor = async (context) => {
    executionLog.push({
      runId: context.run.id,
      taskId: context.task.id,
      order: context.task.order,
      attempt: context.task.attempts,
    });
    if (failureControl.remaining > 0 && context.task.order === failureControl.order) {
      failureControl.remaining -= 1;
      context.report({ stage: 'video', stageLabel: '编码视频 · 测试替身', progress: null });
      throw new Error('测试替身注入：模拟编码器临时故障');
    }
    return realExecutor(context);
  };

  const built = await buildApp({
    binaries,
    executor,
    staticDir: path.resolve(process.cwd(), 'dist', 'web'),
    dataDir,
    sweepIntervalMs: 0,
    ttlMinutes: 60,
  });

  built.app.post('/__test/fail-next', async (request) => {
    const body = (request.body ?? {}) as { order?: number; times?: number };
    failureControl.order = Number.isInteger(body.order) ? Number(body.order) : 2;
    failureControl.remaining = Number.isInteger(body.times) ? Number(body.times) : 1;
    return { ...failureControl, executionLog };
  });

  built.app.post('/__test/reset-log', async () => {
    executionLog.length = 0;
    failureControl.remaining = 0;
    return { ok: true };
  });

  built.app.get('/__test/project/:projectId', async (request) => {
    const { projectId } = request.params as { projectId: string };
    const project = built.store.getProject(projectId);
    return {
      failureControl: { ...failureControl },
      executionLog: executionLog.filter((entry) => entry.runId === project.currentRun?.id),
      run: project.currentRun
        ? {
            id: project.currentRun.id,
            status: project.currentRun.status,
            tasks: project.currentRun.tasks.map((task) => ({
              id: task.id,
              order: task.order,
              status: task.status,
              attempts: task.attempts,
              stage: task.stage,
              artifacts: task.artifacts.length,
            })),
          }
        : null,
    };
  });

  const port = Number(process.env.E2E_PORT ?? 8791);
  await built.app.listen({ port, host: '127.0.0.1' });
  console.log(`[e2e-test-harness] http://127.0.0.1:${port}`);
}

main().catch((error) => {
  console.error('[e2e-test-harness] 启动失败:', error);
  process.exit(1);
});
