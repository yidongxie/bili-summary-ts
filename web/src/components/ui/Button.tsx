import React, { type ButtonHTMLAttributes, type PropsWithChildren } from 'react';

type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger' | 'success';

interface ButtonProps extends PropsWithChildren, ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
}

const variantStyles: Record<ButtonVariant, React.CSSProperties> = {
  primary: {
    background: 'var(--grad-primary)',
    color: 'var(--on-primary)',
    border: '1px solid transparent',
    boxShadow: '0 2px 10px var(--primary-glow)',
  },
  accent: {
    background: 'var(--brand-green-deep)',
    color: 'var(--on-primary)',
    border: '1px solid transparent',
  },
  secondary: {
    background: 'var(--surface-elevated)',
    color: 'var(--ink)',
    border: '1px solid var(--hairline)',
  },
  ghost: {
    background: 'transparent',
    color: 'var(--ink)',
    border: '1px solid transparent',
  },
  danger: {
    background: 'transparent',
    color: 'var(--brand-error)',
    border: '1px solid rgba(225,29,72,0.35)',
  },
  success: {
    background: 'var(--brand-green-deep)',
    color: 'var(--on-primary)',
    border: '1px solid transparent',
  },
};

export const Button = React.memo(function Button({ children, className = '', variant = 'secondary', size = 'md', style, ...props }: ButtonProps) {
  const padding = size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-5 py-2.5 text-sm';
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center gap-1.5 rounded-full font-medium transition-colors duration-150 disabled:opacity-60 disabled:cursor-not-allowed ${padding} ${className}`}
      style={{ ...variantStyles[variant], ...style }}
      {...props}
    >
      {children}
    </button>
  );
});
