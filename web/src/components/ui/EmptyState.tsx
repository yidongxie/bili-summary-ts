import React, { type PropsWithChildren, type ReactNode } from 'react';
import { BookOpen } from 'lucide-react';

interface EmptyStateProps extends PropsWithChildren {
  icon?: ReactNode;
  title?: string;
  desc?: string;
  action?: ReactNode;
}

export const EmptyState = React.memo(function EmptyState({ icon, title, desc, action, children }: EmptyStateProps) {
  return (
    <div
      className="flex flex-col items-center justify-center py-14 px-5 text-center"
      style={{
        border: '1px dashed var(--hairline)',
        borderRadius: 'var(--radius-sm)',
        background: 'transparent',
      }}
    >
      <div className="mb-3" style={{ color: 'var(--muted)' }}>{icon || <BookOpen className="w-9 h-9" strokeWidth={1.4} />}</div>
      {title && <div className="serif-display text-[15px]" style={{ color: 'var(--ink)' }}>{title}</div>}
      {desc && <p className="text-[13px] mt-1.5 leading-relaxed max-w-sm" style={{ color: 'var(--steel)' }}>{desc}</p>}
      {children}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
});
