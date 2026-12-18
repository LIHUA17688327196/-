import { create } from 'zustand';
import type {
  AudioConfig,
  NodeView,
  OptionalNodeType,
  OutputConfig,
  PipelineNodeKey,
  ProjectSettings,
  ProjectView,
} from '../shared/types';
import { api, ApiError } from './api';

export type ToastKind = 'success' | 'error' | 'info';
export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
}
export interface ActionError {
  node: PipelineNodeKey;
  message: string;
}

export type DockTab = 'timeline' | 'delivery';
export type ConnectionState = 'connecting' | 'live' | 'reconnecting';

interface AppState {
  project: ProjectView | null;
  booted: boolean;
  bootError: string | null;
  connection: ConnectionState;
  selectedNode: PipelineNodeKey;
  dockTab: DockTab;
  selectedSegmentId: string | null;
  uploading: boolean;
  urlImporting: boolean;
  startingRun: boolean;
  retryingTaskId: string | null;
  removingNode: OptionalNodeType | null;
  importError: string | null;
  actionError: ActionError | null;
  toasts: Toast[];

  boot: () => Promise<void>;
  applySnapshot: (view: ProjectView) => void;
  setConnection: (connection: ConnectionState) => void;
  setBootError: (message: string | null) => void;
  pushToast: (message: string, kind?: ToastKind) => void;
  dismissToast: (id: number) => void;
  selectNode: (key: PipelineNodeKey) => void;
  setDockTab: (tab: DockTab) => void;
  setSelectedSegmentId: (id: string | null) => void;
  clearImportError: () => void;
  letImportError: (message: string | null) => void;

  renameProject: (name: string) => Promise<void>;
  uploadAsset: (file: File) => Promise<boolean>;
  importFromUrl: (url: string) => Promise<boolean>;
  removeAsset: () => Promise<void>;
  addSegmentAt: (start: number, end: number) => Promise<string | null>;
  updateSegment: (segmentId: string, patch: { name?: string; start?: number; end?: number }) => Promise<void>;
  deleteSegment: (segmentId: string) => Promise<void>;
  updateSettings: (patch: Partial<ProjectSettings>) => Promise<void>;
  addNode: (type: OptionalNodeType) => Promise<void>;
  removeNode: (type: OptionalNodeType) => Promise<void>;
  updateOutput: (patch: Partial<OutputConfig>) => Promise<void>;
  updateAudio: (patch: Partial<AudioConfig>) => Promise<void>;
  run: () => Promise<boolean>;
  retryTask: (taskId: string) => Promise<void>;
}

let toastSeq = 0;
let bootPromise: Promise<void> | null = null;

function messageFromError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return '操作失败，请稍后重试。';
}

function nodeForError(error: unknown, fallback: PipelineNodeKey): PipelineNodeKey {
  if (error instanceof ApiError && error.validation && error.validation.length > 0) {
    return error.validation[0].node;
  }
  return fallback;
}

function presentKeys(project: ProjectView): Set<PipelineNodeKey> {
  return new Set(project.graph.nodes.map((node) => node.id));
}

export const useApp = create<AppState>((set, get) => {
  const pushToast = (message: string, kind: ToastKind = 'info') => {
    toastSeq += 1;
    set((state) => ({ toasts: [...state.toasts.slice(-3), { id: toastSeq, kind, message }] }));
  };

  const applySnapshot = (view: ProjectView, options: { keepSelection?: boolean } = {}) => {
    set((state) => {
      const previous = state.project;
      const ids = presentKeys(view);
      let selectedNode = state.selectedNode;
      if (previous?.id !== view.id) {
        selectedNode = 'import';
      } else if (!ids.has(selectedNode)) {
        selectedNode = view.asset ? (view.currentRun ? 'export' : 'mark') : 'import';
      }
      if (!options.keepSelection && view.asset && selectedNode === 'import' && !previous?.asset) {
        selectedNode = 'mark';
      }
      const selectedSegmentId =
        state.selectedSegmentId && view.segments.some((segment) => segment.id === state.selectedSegmentId)
          ? state.selectedSegmentId
          : (view.segments[0]?.id ?? null);
      let toasts = state.toasts;
      const prevRun = previous?.id === view.id ? previous.currentRun : null;
      const nextRun = view.currentRun;
      if (
        prevRun &&
        prevRun.id === nextRun?.id &&
        prevRun.status === 'running' &&
        nextRun &&
        nextRun.status !== 'running' &&
        !nextRun.stale
      ) {
        toastSeq += 1;
        const message =
          nextRun.status === 'success'
            ? `本轮全部完成：${nextRun.counts.success} 个片段已通过校验，可预览与下载。`
            : nextRun.status === 'partial_failure'
              ? `部分失败：${nextRun.counts.success} 个成功、${nextRun.counts.failed} 个失败，可只重试失败片段。`
              : `本轮全部失败：${nextRun.counts.failed} 个片段未通过，请查看失败原因后重试。`;
        const kind: ToastKind = nextRun.status === 'success' ? 'success' : 'error';
        toasts = [...toasts.slice(-3), { id: toastSeq, kind, message }];
      }
      return {
        project: view,
        selectedNode,
        selectedSegmentId,
        toasts,
        booted: true,
        bootError: null,
      };
    });
  };

  const mutate = async (
    request: () => Promise<ProjectView>,
    fallbackNode: PipelineNodeKey,
    beforeApply?: (view: ProjectView) => void,
  ) => {
    try {
      const view = await request();
      applySnapshot(view);
      beforeApply?.(view);
    } catch (error) {
      const message = messageFromError(error);
      pushToast(message, 'error');
      const node = nodeForError(error, fallbackNode);
      set({ actionError: { node, message } });
      if (node === 'mark' && get().project?.asset) set({ selectedNode: 'mark', dockTab: 'timeline' });
      else if (node === 'export') set({ selectedNode: 'export', dockTab: 'delivery' });
      throw error;
    }
  };

  return {
    project: null,
    booted: false,
    bootError: null,
    connection: 'connecting',
    selectedNode: 'import',
    dockTab: 'timeline',
    selectedSegmentId: null,
    uploading: false,
    urlImporting: false,
    startingRun: false,
    retryingTaskId: null,
    removingNode: null,
    importError: null,
    actionError: null,
    toasts: [],

    async boot() {
      if (bootPromise) return bootPromise;
      bootPromise = (async () => {
        try {
          const view = await api.createProject();
          set({
            project: view,
            booted: true,
            selectedNode: 'import',
            dockTab: 'timeline',
            selectedSegmentId: null,
            bootError: null,
            connection: 'connecting',
          });
        } catch (error) {
          bootPromise = null;
          set({ booted: true, bootError: messageFromError(error) });
        }
      })();
      return bootPromise;
    },

    applySnapshot,
    setConnection(connection) {
      set({ connection });
    },
    setBootError(message) {
      set({ bootError: message });
    },
    pushToast,
    dismissToast(id) {
      set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
    },
    selectNode(key) {
      const state = get();
      if (!state.project) return;
      if (!presentKeys(state.project).has(key)) return;
      const next: Partial<AppState> = { selectedNode: key, actionError: state.actionError?.node === key ? null : state.actionError };
      if (key === 'mark') next.dockTab = 'timeline';
      if (key === 'export') next.dockTab = 'delivery';
      set(next);
    },
    setDockTab(tab) {
      const state = get();
      if (!state.project) return;
      if (tab === 'timeline') set({ dockTab: 'timeline', selectedNode: 'mark' });
      else set({ dockTab: 'delivery', selectedNode: 'export' });
    },
    setSelectedSegmentId(id) {
      set({ selectedSegmentId: id });
    },
    clearImportError() {
      set({ importError: null });
    },
    letImportError(message) {
      set({ importError: message });
    },

    async renameProject(name) {
      const project = get().project;
      if (!project) return;
      try {
        const view = await api.setName(project.id, name);
        applySnapshot(view);
      } catch (error) {
        pushToast(messageFromError(error), 'error');
        throw error;
      }
    },

    async uploadAsset(file) {
      const project = get().project;
      if (!project) return false;
      set({ uploading: true, importError: null, actionError: null });
      try {
        const view = await api.uploadAsset(project.id, file);
        applySnapshot(view);
        set({
          selectedNode: 'mark',
          dockTab: 'timeline',
          selectedSegmentId: view.segments[0]?.id ?? null,
        });
        pushToast('素材解析完成：已获取真实元数据，并生成预览与时间轴缩略图。', 'success');
        return true;
      } catch (error) {
        const message = messageFromError(error);
        set({ importError: message });
        return false;
      } finally {
        set({ uploading: false });
      }
    },

    async importFromUrl(rawUrl) {
      const project = get().project;
      if (!project) return false;
      set({ urlImporting: true, importError: null, actionError: null });
      try {
        const view = await api.importFromUrl(project.id, rawUrl);
        applySnapshot(view);
        set({
          selectedNode: 'mark',
          dockTab: 'timeline',
          selectedSegmentId: view.segments[0]?.id ?? null,
        });
        pushToast('网页直链解析完成，已用 ffprobe 校验并生成预览。', 'success');
        return true;
      } catch (error) {
        set({ importError: messageFromError(error) });
        return false;
      } finally {
        set({ urlImporting: false });
      }
    },

    async removeAsset() {
      const project = get().project;
      if (!project) return;
      try {
        const view = await api.removeAsset(project.id);
        applySnapshot(view);
        set({ selectedNode: 'import', dockTab: 'timeline', selectedSegmentId: null });
        pushToast('素材、片段与旧结果引用已清空。', 'info');
      } catch (error) {
        pushToast(messageFromError(error), 'error');
      }
    },

    async addSegmentAt(start, end) {
      const project = get().project;
      if (!project) return null;
      try {
        const result = await api.addSegment(project.id, start, end);
        applySnapshot(result.project);
        set({ selectedSegmentId: result.segmentId, selectedNode: 'mark', dockTab: 'timeline', actionError: null });
        return result.segmentId;
      } catch (error) {
        pushToast(messageFromError(error), 'error');
        return null;
      }
    },

    async updateSegment(segmentId, patch) {
      const project = get().project;
      if (!project) return;
      await mutate(() => api.updateSegment(project.id, segmentId, patch), 'mark');
    },

    async deleteSegment(segmentId) {
      const project = get().project;
      if (!project) return;
      try {
        const view = await api.deleteSegment(project.id, segmentId);
        applySnapshot(view);
        set((state) => ({
          selectedSegmentId:
            state.selectedSegmentId === segmentId ? (view.segments[0]?.id ?? null) : state.selectedSegmentId,
        }));
      } catch (error) {
        pushToast(messageFromError(error), 'error');
      }
    },

    async updateSettings(patch) {
      const project = get().project;
      if (!project) return;
      await mutate(() => api.updateSettings(project.id, patch), 'mark');
    },

    async addNode(type) {
      const project = get().project;
      if (!project) return;
      await mutate(() => api.addNode(project.id, type), type);
      set({ selectedNode: type });
      pushToast(`已添加「${type === 'output' ? '输出规格' : '提取音频'}」，整批生效。`, 'info');
    },

    async removeNode(type) {
      const project = get().project;
      if (!project) return;
      set({ removingNode: type });
      try {
        const view = await api.removeNode(project.id, type);
        applySnapshot(view);
        set((state) => {
          if (state.selectedNode !== type) return {};
          const fallback: PipelineNodeKey = view.currentRun ? 'export' : view.segments.length ? 'mark' : 'import';
          return { selectedNode: fallback };
        });
        pushToast('节点已移除，相邻连线已按固定流程自动重新连接。', 'info');
      } catch (error) {
        pushToast(messageFromError(error), 'error');
      } finally {
        set({ removingNode: null });
      }
    },

    async updateOutput(patch) {
      const project = get().project;
      if (!project) return;
      await mutate(() => api.updateOutput(project.id, patch), 'output');
    },

    async updateAudio(patch) {
      const project = get().project;
      if (!project) return;
      await mutate(() => api.updateAudio(project.id, patch), 'audio');
    },

    async run() {
      const project = get().project;
      if (!project || get().startingRun) return false;
      if (!project.overall.canRun) {
        pushToast(project.overall.runDisabledReason ?? '当前配置还不能运行。', 'error');
        return false;
      }
      set({ startingRun: true, actionError: null });
      try {
        const view = await api.startRun(project.id);
        applySnapshot(view);
        set({ selectedNode: 'export', dockTab: 'delivery' });
        return true;
      } catch (error) {
        const message = messageFromError(error);
        const node = nodeForError(error, 'export');
        const validation = error instanceof ApiError ? error.validation : undefined;
        pushToast(message, 'error');
        set({
          actionError: { node, message },
          selectedNode: node,
          ...(node === 'mark' ? { dockTab: 'timeline' as DockTab } : node === 'export' ? { dockTab: 'delivery' as DockTab } : {}),
        });
        if (validation && validation.length > 0) {
          const firstSegment = validation.find((item) => item.segmentId)?.segmentId;
          if (firstSegment) set({ selectedSegmentId: firstSegment });
        }
        return false;
      } finally {
        set({ startingRun: false });
      }
    },

    async retryTask(taskId) {
      const project = get().project;
      const run = project?.currentRun;
      if (!project || !run || get().retryingTaskId) return;
      set({ retryingTaskId: taskId, actionError: null });
      try {
        const view = await api.retryTask(project.id, run.id, taskId);
        applySnapshot(view);
        set({ selectedNode: 'export', dockTab: 'delivery' });
        pushToast('失败片段已重新排队；已成功的片段不会重跑。', 'info');
      } catch (error) {
        pushToast(messageFromError(error), 'error');
      } finally {
        set({ retryingTaskId: null });
      }
    },
  };
});

export function selectNodeView(project: ProjectView | null, key: PipelineNodeKey): NodeView | null {
  return project?.nodeViews.find((node) => node.key === key) ?? null;
}
