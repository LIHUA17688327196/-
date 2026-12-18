import { AudioLines, Check, LockKeyhole, Plus, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import type { OptionalNodeType } from '../../shared/types';
import { useApp } from '../store';

const CARDS: Array<{
  type: OptionalNodeType;
  title: string;
  description: string;
  foot: string;
  icon: LucideIcon;
  tone: string;
}> = [
  {
    type: 'output',
    title: '输出规格',
    description: '整批统一分辨率、目标码率与容器编码。',
    foot: 'MP4 / WebM',
    icon: SlidersHorizontal,
    tone: 'amber',
  },
  {
    type: 'audio',
    title: '提取音频',
    description: '仅提取音频，或保留视频并额外交付音频。',
    foot: 'MP3 / M4A / WAV',
    icon: AudioLines,
    tone: 'violet',
  },
];

export function NodeLibrary() {
  const project = useApp((state) => state.project);
  const addNode = useApp((state) => state.addNode);
  if (!project) return <aside className="library" aria-label="节点库" />;
  const locked = project.currentRun?.status === 'running';

  return (
    <aside className="library" aria-label="节点库">
      <div className="library__heading">
        <div>
          <span className="micro-label">NODE LIBRARY</span>
          <h2>节点库</h2>
        </div>
        <span className="count-badge">2 个</span>
      </div>
      <p className="library__lead">只可增删这两个可选节点，整批生效。</p>

      <div className="library__cards">
        {CARDS.map((card) => {
          const added = project.nodes[card.type] !== null;
          const Icon = card.icon;
          const disabled = added || Boolean(locked);
          const reason = added
            ? '该节点已添加，每种可选节点最多一个'
            : locked
              ? '运行进行中，节点与参数已锁定'
              : `添加「${card.title}」`;
          return (
            <article key={card.type} className={`library-card ${added ? 'is-added' : ''}`} data-testid={`library-node-${card.type}`}>
              <div className="library-card__top">
                <span className={`tone-tile tone-tile--${card.tone}`}>
                  <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <span className="library-card__foot">{card.foot}</span>
              </div>
              <h3>{card.title}</h3>
              <p>{card.description}</p>
              <button
                type="button"
                className={`library-card__add ${added ? 'is-added' : ''}`}
                disabled={disabled}
                aria-label={added ? `${card.title}已添加` : `添加${card.title}`}
                title={reason}
                data-testid={`add-node-${card.type}`}
                onClick={() => {
                  void addNode(card.type).catch(() => undefined);
                }}
              >
                {added ? <Check size={14} aria-hidden="true" /> : locked ? <LockKeyhole size={13} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
                <span>{added ? '已添加' : '添加到画布'}</span>
              </button>
            </article>
          );
        })}
      </div>

      <div className="library__rule">
        <span className="library__rule-icon" aria-hidden="true">
          <LockKeyhole size={14} />
        </span>
        <div>
          <strong>主流程固定</strong>
          <p>不支持任意节点、任意连线、分支或循环；配置作用于全部片段，不能单片覆盖。</p>
        </div>
      </div>

      <div className="library__spacer" />
      <div className="library__footnote">
        <span className="micro-label">LOCAL SESSION</span>
        <p>项目与产物仅存在于本次页面会话和本机临时目录，刷新不会恢复。</p>
      </div>
    </aside>
  );
}
