import { CircleAlert } from 'lucide-react';
import { useApp } from '../store';
import { NodeGlyph, StatusPill } from './Ui';
import { ImportPanel } from './ImportPanel';
import {
  AudioPanel,
  ExportPanel,
  MarkPanel,
  OutputPanel,
  ParsePanel,
} from './InspectorPanels';

export function Inspector() {
  const project = useApp((state) => state.project);
  const selectedNode = useApp((state) => state.selectedNode);
  const actionError = useApp((state) => state.actionError);

  if (!project) return <aside className="inspector" aria-label="检查器" />;
  const view = project.nodeViews.find((node) => node.key === selectedNode);
  if (!view) return <aside className="inspector" aria-label="检查器" />;
  const optional = view.key === 'output' || view.key === 'audio';

  return (
    <aside className="inspector" aria-label="检查器">
      <div className="inspector__eyebrow">
        <span className="micro-label">INSPECTOR</span>
        <span className="inspector__eyebrow-line" aria-hidden="true" />
        <span className="micro-label">检查器</span>
      </div>

      <div className="inspector__identity">
        <span className={`inspector__icon tone-tile tone-tile--${view.key}`}>
          <NodeGlyph nodeKey={view.key} size={21} />
        </span>
        <div className="inspector__title">
          <div>
            <h2>{view.name}</h2>
            {optional ? <span className="optional-tag">可选节点</span> : null}
          </div>
          <StatusPill status={view.status} label={view.statusLabel} compact />
        </div>
      </div>

      {actionError?.node === selectedNode ? (
        <div className="inline-alert inline-alert--error inspector__action-error" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <div className="inline-alert__copy">
            <strong>操作没有完成</strong>
            <p>{actionError.message}</p>
          </div>
        </div>
      ) : null}

      <div className="inspector__body">
        {selectedNode === 'import' ? <ImportPanel /> : null}
        {selectedNode === 'parse' ? <ParsePanel /> : null}
        {selectedNode === 'mark' ? <MarkPanel /> : null}
        {selectedNode === 'output' ? <OutputPanel /> : null}
        {selectedNode === 'audio' ? <AudioPanel /> : null}
        {selectedNode === 'export' ? <ExportPanel /> : null}
      </div>
    </aside>
  );
}
