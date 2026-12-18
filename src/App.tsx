import { useEffect } from 'react';
import { CircleAlert, RefreshCw, Scissors, WifiOff } from 'lucide-react';
import { ApiError, api } from './api';
import { useApp } from './store';
import { TopBar } from './components/TopBar';
import { NodeLibrary } from './components/NodeLibrary';
import { FlowCanvas } from './components/FlowCanvas';
import { DeliveryDock } from './components/DeliveryDock';
import { Inspector } from './components/Inspector';
import { Toasts } from './components/Toasts';
import { Spinner } from './components/Ui';

function useProjectEvents() {
  const projectId = useApp((state) => state.project?.id);
  const applySnapshot = useApp((state) => state.applySnapshot);
  const setConnection = useApp((state) => state.setConnection);
  const setBootError = useApp((state) => state.setBootError);

  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    let pollTimer: number | null = null;
    const source = new EventSource(`/api/projects/${encodeURIComponent(projectId)}/events`);

    const stopPolling = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const fetchSnapshot = async () => {
      try {
        const view = await api.fetchProject(projectId);
        if (!disposed) {
          // The fallback poll keeps running (and the banner stays visible) until
          // EventSource itself reconnects; a successful poll is not proof that
          // the live stream recovered.
          applySnapshot(view);
        }
      } catch (error) {
        if (disposed) return;
        if (error instanceof ApiError && error.status === 404) {
          setBootError('本次单页会话已过期，项目和临时产物已按 TTL 清理。刷新页面会开启一个全新的会话。');
          stopPolling();
          source.close();
        }
      }
    };

    const startPolling = () => {
      if (pollTimer !== null || disposed) return;
      void fetchSnapshot();
      pollTimer = window.setInterval(() => void fetchSnapshot(), 1500);
    };

    source.onopen = () => {
      if (disposed) return;
      setConnection('live');
      stopPolling();
    };
    source.addEventListener('snapshot', (event) => {
      if (disposed) return;
      try {
        const view = JSON.parse((event as MessageEvent).data);
        applySnapshot(view);
        setConnection('live');
        stopPolling();
      } catch {
        // 忽略一条损坏事件，EventSource 或轮询会继续同步完整快照
      }
    });
    source.onerror = () => {
      if (disposed) return;
      setConnection('reconnecting');
      startPolling();
    };

    return () => {
      disposed = true;
      source.close();
      stopPolling();
    };
  }, [projectId, applySnapshot, setConnection, setBootError]);
}

export default function App() {
  const boot = useApp((state) => state.boot);
  const booted = useApp((state) => state.booted);
  const bootError = useApp((state) => state.bootError);
  const project = useApp((state) => state.project);
  const connection = useApp((state) => state.connection);
  const running = useApp((state) => state.project?.currentRun?.status === 'running');

  useEffect(() => {
    void boot();
  }, [boot]);

  useProjectEvents();

  useEffect(() => {
    if (!running) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [running]);

  if (!booted && !project) {
    return (
      <div className="boot-screen">
        <div className="boot-screen__mark" aria-hidden="true">
          <Scissors size={22} />
        </div>
        <Spinner size={18} />
        <span>正在建立单页会话…</span>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="boot-screen boot-screen--error" role="alert">
        <span className="boot-screen__error-icon" aria-hidden="true">
          <CircleAlert size={24} />
        </span>
        <h1>还无法开始</h1>
        <p>{bootError ?? '无法创建本地项目，请确认服务已启动。'}</p>
        <p className="boot-screen__hint">
          请在项目目录运行 <code>npm run dev</code>（或 <code>npm run build &amp;&amp; npm start</code>）后重试。
        </p>
        <button type="button" className="button button--primary" onClick={() => window.location.reload()}>
          <RefreshCw size={15} aria-hidden="true" />
          重新加载
        </button>
      </div>
    );
  }

  return (
    <div className="app">
      <TopBar />
      {connection === 'reconnecting' ? (
        <div className="connection-banner" role="status">
          <WifiOff size={14} aria-hidden="true" />
          <span>实时连接中断，正在自动重连并通过轮询同步完整任务状态；不会重复计入已完成任务。</span>
        </div>
      ) : null}
      {bootError ? (
        <div className="connection-banner connection-banner--error" role="alert">
          <CircleAlert size={14} aria-hidden="true" />
          <span>{bootError}</span>
          <button type="button" className="mini-button" onClick={() => window.location.reload()}>
            刷新并开始新会话
          </button>
        </div>
      ) : null}
      <main className="workspace">
        <NodeLibrary />
        <section className="stage" aria-label="节点工作区">
          <FlowCanvas />
          <DeliveryDock />
        </section>
        <Inspector />
      </main>
      <Toasts />
    </div>
  );
}
