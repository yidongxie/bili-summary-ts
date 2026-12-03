import React, { type PropsWithChildren } from 'react';

type GlassCardVariant = 'default' | 'readable' | 'subtle';

interface GlassCardProps extends PropsWithChildren {
  className?: string;
  variant?: GlassCardVariant;
  style?: React.CSSProperties;
}

// Kept the historical name so call sites stay stable; surfaces are now
// paper stock rather than glass.
const variants: Record<GlassCardVariant, React.CSSProperties> = {
  default: {
    background: 'var(--surface-elevated)',
    border: '1px solid var(--hairline)',
  },
  readable: {
    background: 'var(--surface-elevated)',
    border: '1px solid var(--hairline)',
  },
  subtle: {
    background: 'var(--surface)',
    border: '1px solid var(--hairline-soft)',
  },
};

export const GlassCard = React.memo(function GlassCard({ children, className = '', variant = 'default', style }: GlassCardProps) {
  return (
    <div className={className} style={{ borderRadius: 'var(--radius-sm)', ...variants[variant], ...style }}>
      {children}
    </div>
  );
});
