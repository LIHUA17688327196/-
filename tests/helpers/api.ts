import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { buildApp, type BuildAppOptions } from '../../server/app.js';
import { resolveBinaries } from '../../server/binaries.js';
import type { ProjectView, ValidationError } from '../../shared/types.js';

export class TestApi {
  constructor(readonly base: string) {}

  async raw(pathname: string, init?: RequestInit): Promise<Response> {
    return fetch(this.base + pathname, init);
  }

  async json<T = ProjectView>(pathname: string, init?: RequestInit, expectedStatuses: number[] = []): Promise<T> {
    const response = await fetch(this.base + pathname, init);
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    if (expectedStatuses.length > 0) {
      if (!expectedStatuses.includes(response.status)) {
        throw new Error(`Unexpected HTTP ${response.status} for ${pathname}: ${text.slice(0, 800)}`);
      }
    } else if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${pathname}: ${text.slice(0, 800)}`);
    }
    return body as T;
  }

  post<T = ProjectView>(pathname: string, body: unknown = {}): Promise<T> {
    return this.json<T>(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  patch<T = ProjectView>(pathname: string, body: unknown): Promise<T> {
    return this.json<T>(pathname, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  delete<T = ProjectView>(pathname: string): Promise<T> {
    return this.json<T>(pathname, { method: 'DELETE' });
  }

  async createProject(name = '自动测试'): Promise<ProjectView> {
    return this.post<ProjectView>('/api/projects', { name });
  }

  async upload(projectId: string, filePath: string, name?: string): Promise<ProjectView> {
    const form = new FormData();
    const bytes = fs.readFileSync(filePath);
    form.append('file', new Blob([bytes], { type: 'video/mp4' }), name ?? path.basename(filePath));
    return this.json<ProjectView>(`/api/projects/${projectId}/asset`, { method: 'POST', body: form });
  }

  async errorJson(pathname: string, init?: RequestInit): Promise<{ status: number; body: { error?: { code?: string; message?: string; validation?: ValidationError[] } } }> {
    const response = await fetch(this.base + pathname, init);
    const body = (await response.json()) as { error?: { code?: string; message?: string; validation?: ValidationError[] } };
    return { status: response.status, body };
  }

  async addSegment(projectId: string, start: number, end: number, name?: string): Promise<{ project: ProjectView; segmentId: string }> {
    return this.post(`/api/projects/${projectId}/segments`, name === undefined ? { start, end } : { start, end, name });
  }

  async waitForRun(projectId: string, timeoutMs = 120_000): Promise<ProjectView> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const view = await this.json<ProjectView>(`/api/projects/${projectId}`);
      if (!view.currentRun) throw new Error('No current run was created');
      if (view.currentRun.status !== 'running') return view;
      await new Promise((resolve) => setTimeout(resolve, 70));
    }
    throw new Error('Timed out waiting for the real processing run');
  }

  async download(urlPath: string): Promise<{ status: number; headers: Headers; bytes: Uint8Array }> {
    const response = await fetch(this.base + urlPath);
    if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
    return {
      status: response.status,
      headers: response.headers,
      bytes: new Uint8Array(await response.arrayBuffer()),
    };
  }
}

export interface TestServer {
  api: TestApi;
  built: Awaited<ReturnType<typeof buildApp>>;
  dataDir: string;
  close: () => Promise<void>;
}

export async function startTestServer(overrides: Partial<BuildAppOptions> = {}): Promise<TestServer> {
  const dataDir = overrides.dataDir
    ? path.resolve(overrides.dataDir)
    : path.resolve('.tmp', 'test-runtime', randomUUID());
  fs.mkdirSync(dataDir, { recursive: true });
  const built = await buildApp({
    staticDir: false,
    sweepIntervalMs: 0,
    ...overrides,
    dataDir,
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const address = built.app.server.address();
  if (!address || typeof address === 'string') throw new Error('Could not resolve ephemeral test port');
  const api = new TestApi(`http://127.0.0.1:${address.port}`);
  return {
    api,
    built,
    dataDir,
    async close() {
      await built.app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export function probeFile(filePath: string) {
  const binaries = resolveBinaries();
  const result = spawnSync(
    binaries.ffprobePath,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { encoding: 'utf8', windowsHide: true },
  );
  if (result.status !== 0) throw new Error(`ffprobe failed for ${filePath}: ${result.stderr}`);
  return JSON.parse(result.stdout) as {
    streams: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
    }>;
    format: { duration?: string; format_name?: string; size?: string };
  };
}

/** Samples the average color of one frame by decoding to a single RGB pixel. */
export function sampleColorAt(filePath: string, seconds: number): { r: number; g: number; b: number } {
  const binaries = resolveBinaries();
  const result = spawnSync(
    binaries.ffmpegPath,
    ['-hide_banner', '-loglevel', 'error', '-ss', String(seconds), '-i', filePath, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { windowsHide: true, maxBuffer: 1024 * 1024 },
  );
  if (result.status !== 0 || result.stdout.length < 3) {
    throw new Error(`frame sample failed: ${result.stderr?.toString()}`);
  }
  return { r: result.stdout[0], g: result.stdout[1], b: result.stdout[2] };
}

export function classifyColor(color: { r: number; g: number; b: number }): 'red' | 'green' | 'blue' | 'yellow' | 'other' {
  if (color.r > 150 && color.g < 100 && color.b < 100) return 'red';
  if (color.g > 150 && color.r < 100 && color.b < 100) return 'green';
  if (color.b > 150 && color.r < 100 && color.g < 100) return 'blue';
  if (color.r > 150 && color.g > 150 && color.b < 100) return 'yellow';
  return 'other';
}

export function artifactByKind(project: ProjectView, taskOrder: number, kind: 'video' | 'audio') {
  const artifact = project.currentRun?.tasks.find((task) => task.order === taskOrder)?.artifacts.find((item) => item.kind === kind);
  if (!artifact) throw new Error(`Missing ${kind} artifact for task ${taskOrder}`);
  return artifact;
}
