import type {
  AudioConfig,
  OptionalNodeType,
  OutputConfig,
  ProjectSettings,
  ProjectView,
  ValidationError,
} from '../shared/types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly validation?: ValidationError[];

  constructor(status: number, code: string, message: string, validation?: ValidationError[]) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.validation = validation;
  }
}

async function parseError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as {
      error?: { code?: string; message?: string; validation?: ValidationError[] };
    };
    return new ApiError(
      response.status,
      body.error?.code ?? 'REQUEST_FAILED',
      body.error?.message ?? `请求失败（HTTP ${response.status}）。`,
      body.error?.validation,
    );
  } catch {
    return new ApiError(response.status, 'REQUEST_FAILED', `请求失败（HTTP ${response.status}）。`);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接本地服务，请确认服务仍在运行并检查网络连接。');
  }
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as T;
}

function jsonBody(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export interface AddSegmentResponse {
  project: ProjectView;
  segmentId: string;
}

export const api = {
  createProject(): Promise<ProjectView> {
    return request<ProjectView>('/api/projects', jsonBody('POST', {}));
  },
  fetchProject(projectId: string): Promise<ProjectView> {
    return request<ProjectView>(`/api/projects/${encodeURIComponent(projectId)}`);
  },
  async setName(projectId: string, name: string): Promise<ProjectView> {
    return request<ProjectView>(`/api/projects/${encodeURIComponent(projectId)}`, jsonBody('PATCH', { name }));
  },
  async uploadAsset(projectId: string, file: File): Promise<ProjectView> {
    const form = new FormData();
    form.append('file', file, file.name);
    return request<ProjectView>(`/api/projects/${encodeURIComponent(projectId)}/asset`, {
      method: 'POST',
      body: form,
    });
  },
  async importFromUrl(projectId: string, url: string): Promise<ProjectView> {
    return request<ProjectView>(`/api/projects/${encodeURIComponent(projectId)}/asset/url`, jsonBody('POST', { url }));
  },
  async removeAsset(projectId: string): Promise<ProjectView> {
    return request<ProjectView>(`/api/projects/${encodeURIComponent(projectId)}/asset`, { method: 'DELETE' });
  },
  async addSegment(projectId: string, start: number, end: number): Promise<AddSegmentResponse> {
    return request<AddSegmentResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/segments`,
      jsonBody('POST', { start, end }),
    );
  },
  async updateSegment(
    projectId: string,
    segmentId: string,
    patch: { name?: string; start?: number; end?: number },
  ): Promise<ProjectView> {
    return request<ProjectView>(
      `/api/projects/${encodeURIComponent(projectId)}/segments/${encodeURIComponent(segmentId)}`,
      jsonBody('PATCH', patch),
    );
  },
  async deleteSegment(projectId: string, segmentId: string): Promise<ProjectView> {
    return request<ProjectView>(
      `/api/projects/${encodeURIComponent(projectId)}/segments/${encodeURIComponent(segmentId)}`,
      { method: 'DELETE' },
    );
  },
  async updateSettings(projectId: string, patch: Partial<ProjectSettings>): Promise<ProjectView> {
    return request<ProjectView>(
      `/api/projects/${encodeURIComponent(projectId)}/settings`,
      jsonBody('PATCH', patch),
    );
  },
  async addNode(projectId: string, type: OptionalNodeType): Promise<ProjectView> {
    return request<ProjectView>(`/api/projects/${encodeURIComponent(projectId)}/nodes`, jsonBody('POST', { type }));
  },
  async removeNode(projectId: string, type: OptionalNodeType): Promise<ProjectView> {
    return request<ProjectView>(
      `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(type)}`,
      { method: 'DELETE' },
    );
  },
  async updateOutput(projectId: string, patch: Partial<OutputConfig>): Promise<ProjectView> {
    return request<ProjectView>(
      `/api/projects/${encodeURIComponent(projectId)}/nodes/output`,
      jsonBody('PATCH', patch),
    );
  },
  async updateAudio(projectId: string, patch: Partial<AudioConfig>): Promise<ProjectView> {
    return request<ProjectView>(
      `/api/projects/${encodeURIComponent(projectId)}/nodes/audio`,
      jsonBody('PATCH', patch),
    );
  },
  async startRun(projectId: string): Promise<ProjectView> {
    return request<ProjectView>(`/api/projects/${encodeURIComponent(projectId)}/runs`, jsonBody('POST', {}));
  },
  async retryTask(projectId: string, runId: string, taskId: string): Promise<ProjectView> {
    return request<ProjectView>(
      `/api/projects/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/retry`,
      jsonBody('POST', {}),
    );
  },
};
