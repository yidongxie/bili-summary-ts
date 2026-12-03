import { X } from 'lucide-react';
import { useDialogBehavior } from '@/lib/useDialog';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmModal({ open, title, message, confirmLabel = '确认', danger = false, onConfirm, onClose }: ConfirmModalProps) {
  const dialogRef = useDialogBehavior<HTMLDivElement>(open, onClose);
  if (!open) return null;
  return (
    <div
      className='dialog-overlay fixed inset-0 z-50 flex items-center justify-center px-4'
      style={{ background: 'rgba(36,31,23,0.45)', backdropFilter: 'blur(8px)' }}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role='dialog'
        aria-modal='true'
        aria-label={title}
        className='dialog-card w-full max-w-sm p-6 flex flex-col gap-4'
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--surface-elevated)',
          border: '1px solid var(--hairline)',
          borderRadius: 'var(--radius-sm)',
          boxShadow: 'rgba(36,31,23,0.18) 0 24px 64px',
        }}
      >
        <div className='flex items-start justify-between gap-3'>
          <h3 className='text-lg serif-display' style={{ color: 'var(--ink)' }}>{title}</h3>
          <button type='button' onClick={onClose} className='icon-btn shrink-0' style={{ width: 28, height: 28 }} aria-label='关闭'>
            <X className='w-4 h-4' />
          </button>
        </div>
        <p className='text-sm' style={{ color: 'var(--steel)', lineHeight: 1.65 }}>{message}</p>
        <div className='flex justify-end gap-2'>
          <button type='button' onClick={onClose} className='px-4 py-2 text-sm font-medium tracking-wide' style={{ background: 'transparent', color: 'var(--ink)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}>
            取消
          </button>
          <button
            type='button'
            onClick={() => { onConfirm(); onClose(); }}
            className='px-4 py-2 text-sm font-medium tracking-wide'
            style={{ background: danger ? 'var(--brand-error)' : 'var(--primary)', color: 'var(--on-primary)', border: `1px solid ${danger ? 'var(--brand-error)' : 'var(--primary)'}`, borderRadius: 'var(--radius-xs)' }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
