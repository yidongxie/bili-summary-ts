import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useDialogBehavior } from '@/lib/useDialog';

interface PromptModalProps {
  open: boolean;
  title: string;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  onConfirm: (value: string) => void;
  onClose: () => void;
}

export function PromptModal({ open, title, label, defaultValue = '', placeholder, confirmLabel = '确认', onConfirm, onClose }: PromptModalProps) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useDialogBehavior<HTMLDivElement>(open, onClose);

  useEffect(() => {
    if (open) {
      setValue(defaultValue);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open, defaultValue]);

  if (!open) return null;

  function submit() {
    const v = value.trim();
    if (!v) return;
    onConfirm(v);
    onClose();
  }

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
        {label && <label className='kicker' style={{ color: 'var(--steel)' }}>{label}</label>}
        <input
          ref={inputRef}
          type='text'
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
          placeholder={placeholder}
          className='w-full px-3 py-2 text-sm'
          style={{ background: 'var(--canvas)', color: 'var(--ink)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
        />
        <div className='flex justify-end gap-2'>
          <button type='button' onClick={onClose} className='px-4 py-2 text-sm font-medium tracking-wide' style={{ background: 'transparent', color: 'var(--ink)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}>
            取消
          </button>
          <button type='button' onClick={submit} className='px-4 py-2 text-sm font-medium tracking-wide' style={{ background: 'var(--primary)', color: 'var(--on-primary)', border: '1px solid var(--primary)', borderRadius: 'var(--radius-xs)' }}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
