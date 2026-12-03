import { useState } from 'react';
import { Pencil, Merge, Trash2 } from 'lucide-react';
import { renameTag, mergeTag, deleteTag as deleteTagApi } from '@/lib/api';
import { EmptyState } from '@/components/ui/EmptyState';
import { useDialogBehavior } from '@/lib/useDialog';
import { PromptModal } from './PromptModal';
import { ConfirmModal } from './ConfirmModal';

interface TagManagerModalProps {
  tags: string[];
  onClose: () => void;
  onRefresh: () => void | Promise<void>;
  onShowToast: (msg: string, type: 'ok' | 'error' | 'info') => void;
}

export function TagManagerModal({ tags, onClose, onRefresh, onShowToast }: TagManagerModalProps) {
  const [promptState, setPromptState] = useState<{ kind: 'rename' | 'merge'; tag: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const dialogRef = useDialogBehavior<HTMLDivElement>(true, onClose);

  async function runPromptAction(kind: 'rename' | 'merge', oldName: string, next: string) {
    if (!next || next === oldName) return;
    try {
      const data = kind === 'rename'
        ? await renameTag({ from: oldName, to: next })
        : await mergeTag({ from: oldName, to: next });
      await onRefresh();
      onShowToast(
        kind === 'rename' ? `已更新 ${data.changed || 0} 条收藏` : `已合并 ${data.changed || 0} 条收藏`,
        'ok',
      );
    } catch (err: any) {
      onShowToast((kind === 'rename' ? '重命名失败：' : '合并失败：') + (err.message || ''), 'error');
    }
  }

  async function runDelete(name: string) {
    try {
      const data = await deleteTagApi({ name });
      await onRefresh();
      onShowToast(`已移除 ${data.changed || 0} 条收藏中的标签`, 'ok');
    } catch (err: any) {
      onShowToast('删除标签失败：' + (err.message || ''), 'error');
    }
  }

  return (
    <>
    <div className="dialog-overlay fixed inset-0 z-50 flex items-center justify-center px-4" style={{ background: 'rgba(36,31,23,0.45)', backdropFilter: 'blur(8px)' }} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="标签管理"
        className="dialog-card w-full max-w-lg p-6 flex flex-col gap-4"
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--surface-elevated)',
          border: '1px solid var(--hairline)',
          borderRadius: 'var(--radius-sm)',
          boxShadow: 'rgba(36,31,23,0.18) 0 24px 64px',
        }}
      >
        <div>
          <h3 className="text-lg serif-display" style={{ color: 'var(--ink)' }}>标签管理</h3>
          <p className="text-xs mt-1" style={{ color: 'var(--stone)' }}>可重命名、合并或从所有收藏移除标签。</p>
        </div>
        <div className="max-h-80 overflow-y-auto flex flex-col gap-2">
          {tags.length ? tags.map((name) => (
            <div key={name} className="flex items-center gap-1.5 pl-3 pr-1.5 py-1.5" style={{ background: 'transparent', border: '1px solid var(--hairline-soft)', borderRadius: 'var(--radius-xs)' }}>
              <span className="text-sm font-semibold flex-1 truncate" style={{ color: 'var(--brand-tag)' }}>#{name}</span>
              <button type="button" onClick={() => setPromptState({ kind: 'rename', tag: name })} title="重命名" aria-label={`重命名标签 ${name}`} className="icon-btn" style={{ width: 28, height: 28, background: 'transparent', border: '1px solid transparent' }}><Pencil className="w-3.5 h-3.5" /></button>
              <button type="button" onClick={() => setPromptState({ kind: 'merge', tag: name })} title="合并到其他标签" aria-label={`合并标签 ${name}`} className="icon-btn" style={{ width: 28, height: 28, background: 'transparent', border: '1px solid transparent' }}><Merge className="w-3.5 h-3.5" /></button>
              <button type="button" onClick={() => setDeleteTarget(name)} title="删除标签" aria-label={`删除标签 ${name}`} className="icon-btn" style={{ width: 28, height: 28, background: 'transparent', border: '1px solid transparent', color: 'var(--brand-error)' }}><Trash2 className="w-3.5 h-3.5" /></button>
            </div>
          )) : <EmptyState title="暂无标签" desc="收藏内容添加标签后会出现在这里。" />}
        </div>
        <button type="button" onClick={onClose} className="self-end text-sm px-4 py-1.5" style={{ background: 'transparent', color: 'var(--ink)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}>完成</button>
      </div>
    </div>

      <PromptModal
        open={promptState !== null}
        title={promptState?.kind === 'merge' ? `合并 #${promptState?.tag}` : `重命名 #${promptState?.tag}`}
        label={promptState?.kind === 'merge' ? '合并到哪个标签' : '新的标签名'}
        defaultValue={promptState?.tag || ''}
        placeholder={promptState?.kind === 'merge' ? '输入目标标签名' : '输入新标签名'}
        confirmLabel={promptState?.kind === 'merge' ? '合并' : '重命名'}
        onConfirm={(v) => promptState && runPromptAction(promptState.kind, promptState.tag, v)}
        onClose={() => setPromptState(null)}
      />
      <ConfirmModal
        open={deleteTarget !== null}
        title="删除标签"
        message={`确定从所有收藏中移除 #${deleteTarget || ''} 吗？此操作不会删除收藏内容。`}
        confirmLabel="删除"
        danger
        onConfirm={() => deleteTarget && runDelete(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
      />
    </>
  );
}
