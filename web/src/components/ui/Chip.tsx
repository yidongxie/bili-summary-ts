import React, { type ButtonHTMLAttributes, type PropsWithChildren } from 'react';

type ChipTone = 'blue' | 'green' | 'red' | 'gray';

interface ChipProps extends PropsWithChildren, ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  tone?: ChipTone;
}

// Editorial annotation chips: transparent paper with a hairline rule.
// Active state flips to an ink block, like a stamped label.
const tones: Record<ChipTone, { color: string }> = {
  blue: { color: 'var(--brand-tag)' },
  green: { color: 'var(--brand-green-deep)' },
  red: { color: 'var(--brand-error)' },
  gray: { color: 'var(--steel)' },
};

export const Chip = React.memo(function Chip({ children, active = false, tone = 'blue', className = '', style, ...props }: ChipProps) {
  const t = tones[tone];
  return (
    <button
      type="button"
      className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] transition-colors disabled:opacity-50 ${className}`}
      style={{
        background: active ? 'var(--primary)' : 'transparent',
        color: active ? 'var(--on-primary)' : t.color,
        border: `1px solid ${active ? 'var(--primary)' : 'var(--hairline)'}`,
        borderRadius: 'var(--radius-xs)',
        fontWeight: active ? 600 : 500,
        letterSpacing: '0.02em',
        ...style,
      }}
      {...props}
    >
      {children}
    </button>
  );
});
