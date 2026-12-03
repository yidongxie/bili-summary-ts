import { useDialogBehavior } from '@/lib/useDialog';

export interface ObsidianModalState {
  md: string;
  uri: string;
  filePath: string;
  copied: boolean;
}

interface ObsidianExportModalProps {
  state: ObsidianModalState;
  onClose: () => void;
  onShowToast: (msg: string, type: 'ok' | 'error' | 'info') => void;
}

export function ObsidianExportModal({ state, onClose, onShowToast }: ObsidianExportModalProps) {
  const dialogRef = useDialogBehavior<HTMLDivElement>(true, onClose);
  async function copyAgain() {
    try {
      await navigator.clipboard.writeText(state.md);
      onShowToast('已复制到剪贴板', 'ok');
    } catch {
      onShowToast(
        '剪贴板不可用，请手动复制下面的内容（远程访问下浏览器可能限制剪贴板，可以改用 https）',
        'error',
      );
    }
  }

  return (
    <div
      className="dialog-overlay fixed inset-0 z-50 flex items-center justify-center px-4"
      style={{ background: 'rgba(36,31,23,0.45)', backdropFilter: 'blur(8px)' }}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="同步到 Obsidian"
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
          <h3 className="text-lg serif-display" style={{ color: 'var(--ink)' }}>
            发送到 Obsidian
          </h3>
          <p className="text-xs mt-1" style={{ color: 'var(--stone)' }}>
            目标笔记：<code className="font-mono">{state.filePath}.md</code>
          </p>
        </div>

        {state.copied ? (
          <div
            className="px-3 py-3 text-sm"
            style={{
              background: 'rgba(63,107,82,0.07)',
              border: '1px solid rgba(63,107,82,0.25)',
              borderRadius: 'var(--radius-xs)',
              color: 'var(--brand-green-deep)',
            }}
          >
            <div className="font-semibold mb-1">✓ 已尝试把完整 Markdown 写入 Obsidian，并已复制到剪贴板</div>
            <div className="leading-relaxed">
              如果 Obsidian 只创建了标题或空笔记，请在 Obsidian 里按 <kbd className="kbd">Ctrl+V</kbd> 粘贴剪贴板里的完整内容。
            </div>
          </div>
        ) : (
          <div
            className="px-3 py-3 text-sm"
            style={{
              background: 'rgba(168,106,28,0.07)',
              border: '1px solid rgba(168,106,28,0.30)',
              borderRadius: 'var(--radius-xs)',
              color: 'var(--brand-warn)',
            }}
          >
            <div className="font-semibold mb-1">⚠ 浏览器拦截了剪贴板</div>
            <div className="leading-relaxed">
              这通常发生在 http 远程访问。点下面「再次复制」按钮触发用户手势，或手动选中文本复制。
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={copyAgain}
            className="text-sm px-3 py-1.5 font-medium transition-colors"
            style={{
              background: 'transparent',
              color: 'var(--brand-tag)',
              border: '1px solid var(--hairline)',
              borderRadius: 'var(--radius-xs)',
            }}
          >
            再次复制
          </button>
          <a
            href={state.uri}
            className="text-sm px-3 py-1.5 font-medium transition-colors"
            style={{
              background: 'var(--primary)',
              color: 'var(--on-primary)',
              border: '1px solid var(--primary)',
              borderRadius: 'var(--radius-xs)',
            }}
          >
            重新唤起 Obsidian
          </a>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto text-sm px-3 py-1.5 transition-colors"
            style={{
              background: 'transparent',
              color: 'var(--steel)',
              border: '1px solid var(--hairline)',
              borderRadius: 'var(--radius-xs)',
            }}
          >
            完成
          </button>
        </div>

        <details className="text-xs" style={{ color: 'var(--steel)' }}>
          <summary className="cursor-pointer select-none">手动复制（点开查看完整 Markdown）</summary>
          <textarea
            readOnly
            value={state.md}
            className="mt-2 w-full font-mono text-xs"
            style={{
              background: 'var(--canvas)',
              border: '1px solid var(--hairline)',
              color: 'var(--ink)',
              borderRadius: 'var(--radius-xs)',
              padding: '0.5rem 0.75rem',
              minHeight: 160,
              maxHeight: 320,
              resize: 'vertical',
            }}
          />
        </details>
      </div>
    </div>
  );
}
