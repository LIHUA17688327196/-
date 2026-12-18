import fs from 'node:fs';
import {
  artifactFilenameForTask,
  artifactPathForTask,
  buildAudioArgs,
  buildTaskProgress,
  buildVideoArgs,
  planEntriesForTask,
  runFfmpegWithProgress,
  verifyArtifact,
} from './ffmpeg.js';
import { effectiveOutputConfig } from './plan.js';
import type { TaskExecutionContext, TaskExecutor, StoredArtifact } from './models.js';

export interface FfmpegExecutorOptions {
  ffmpegPath: string;
  ffprobePath: string;
  /** Safety valve for a stuck encoder; not a content-dependent delay. */
  taskTimeoutMs?: number;
}

export function createFfmpegExecutor(options: FfmpegExecutorOptions): TaskExecutor {
  const { ffmpegPath, ffprobePath, taskTimeoutMs = 30 * 60 * 1000 } = options;

  return async function executeTask(context: TaskExecutionContext): Promise<StoredArtifact[]> {
    const { run, task, sourcePath, outputDir, report } = context;
    await fs.promises.mkdir(outputDir, { recursive: true });
    const entries = planEntriesForTask(run, task);
    if (entries.length === 0) throw new Error('任务准备失败：没有可执行的输出阶段。');

    const pending: Array<{
      item: (typeof entries)[number];
      artifactPath: string;
      filename: string;
    }> = [];

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const phaseCount = entries.length;
      const baseProgress = Math.round((index / phaseCount) * 96);
      const initialProgress = index === 0 ? null : baseProgress;
      report({
        stage: entry.kind,
        stageLabel: entry.label,
        progress: initialProgress,
      });

      const filename = artifactFilenameForTask(run, task, entry.kind, entry.format);
      const artifactPath = artifactPathForTask(outputDir, entry.kind, entry.format);
      const args =
        entry.kind === 'video'
          ? buildVideoArgs({
              sourcePath,
              start: task.start,
              duration: task.duration,
              config: effectiveOutputConfig(run.config.output),
              hasAudio: run.config.sourceHasAudio,
              outputPath: artifactPath,
            })
          : buildAudioArgs({
              sourcePath,
              start: task.start,
              duration: task.duration,
              format: entry.format as 'mp3' | 'm4a' | 'wav',
              outputPath: artifactPath,
            });

      let lastProgress = initialProgress === null ? -1 : initialProgress;
      try {
        await runFfmpegWithProgress({
          ffmpegPath,
          args,
          timeoutMs: taskTimeoutMs,
          onProgress: (mediaSeconds) => {
            const fraction = task.duration > 0 ? mediaSeconds / task.duration : 0;
            const progress = buildTaskProgress({ phaseIndex: index, phaseCount, fraction });
            if (progress !== lastProgress) {
              lastProgress = progress;
              report({ stage: entry.kind, stageLabel: entry.label, progress });
            }
          },
        });
      } catch (error) {
        // A phase must fail the whole segment task. No partial delivery leaks out.
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${entry.label}失败：${message}`);
      }
      pending.push({ item: entry, artifactPath, filename });
    }

    report({ stage: 'verify', stageLabel: '校验产物', progress: 97 });
    const artifacts: StoredArtifact[] = [];
    for (const entry of pending) {
      try {
        artifacts.push(
          await verifyArtifact({
            ffprobePath,
            artifactPath: entry.artifactPath,
            filename: entry.filename,
            item: entry.item,
            task,
            run,
          }),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(message.startsWith('产物校验失败') ? message : `产物校验失败：${message}`);
      }
    }
    return artifacts;
  };
}
