import React, { useId, type PropsWithChildren, type ReactNode } from 'react';

interface EmptyStateProps extends PropsWithChildren {
  icon?: ReactNode;
  title?: string;
  desc?: string;
  action?: ReactNode;
}

function SproutIllustration() {
  const gid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  return (
    <svg width="96" height="96" viewBox="0 0 96 96" fill="none" className="float-slow" aria-hidden="true">
      <defs>
        <linearGradient id={`es-leaf-${gid}`} x1="24" y1="20" x2="72" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--brand-green)" />
          <stop offset="1" stopColor="var(--brand-annotate)" />
        </linearGradient>
      </defs>
      <ellipse cx="48" cy="80" rx="26" ry="4" fill="var(--hairline-soft)" />
      <path
        d="M16 62c10-5 22-5 32 0 10-5 22-5 32 0v14c-10-5-22-5-32 0-10-5-22-5-32 0z"
        fill="var(--surface-elevated)"
        stroke="var(--hairline)"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path d="M48 62v14" stroke="var(--hairline)" strokeWidth="2" />
      <path d="M24 66c7-2.5 13-2.5 19 0M53 66c7-2.5 13-2.5 19 0" stroke="var(--hairline-soft)" strokeWidth="2" strokeLinecap="round" />
      <path d="M48 58V36" stroke={`url(#es-leaf-${gid})`} strokeWidth="3" strokeLinecap="round" />
      <path d="M48 44c-2-13-12-19-25-19 0 13 10 19 25 19z" fill={`url(#es-leaf-${gid})`} opacity="0.8" />
      <path d="M48 38c2-10 11-16 22-16 0 11-9 16-22 16z" fill={`url(#es-leaf-${gid})`} />
      <circle cx="74" cy="30" r="2.5" fill="var(--brand-green-soft)" />
      <circle cx="22" cy="32" r="2" fill="var(--brand-tag)" opacity="0.55" />
      <circle cx="66" cy="14" r="1.5" fill="var(--brand-green)" opacity="0.5" />
    </svg>
  );
}

export const EmptyState = React.memo(function EmptyState({ icon, title, desc, action, children }: EmptyStateProps) {
  return (
    <div
      className="flex flex-col items-center justify-center py-14 px-5 rounded-lg text-center"
      style={{
        border: '1px solid var(--hairline-soft)',
        background: 'var(--surface)',
      }}
    >
      <div className="mb-3" style={{ color: 'var(--stone)' }}>{icon || <SproutIllustration />}</div>
      {title && <div className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>{title}</div>}
      {desc && <p className="text-sm mt-1 leading-relaxed" style={{ color: 'var(--steel)' }}>{desc}</p>}
      {children}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
});