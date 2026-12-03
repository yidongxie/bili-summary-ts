import React from 'react';

export function BrandIcon({ size = 44 }: { size?: number }) {
  return (
    <img
      src="/brand-icon.svg"
      alt="BiliStudy"
      width={size}
      height={size}
      className="shrink-0"
      style={{ borderRadius: size >= 40 ? 4 : 3 }}
    />
  );
}

/** Full-bleed paper grain; sits above the canvas colour, below all content. */
export const AmbientBackdrop = React.memo(function AmbientBackdrop() {
  return <div aria-hidden className="ambient-paper fixed inset-0 pointer-events-none" />;
});

/** The brand mark as a vermilion seal — BiliStudy's editorial signature. */
export const LogoMark = React.memo(function LogoMark({ size = 34 }: { size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex items-center justify-center shrink-0 select-none"
      style={{
        width: size,
        height: size,
        background: 'var(--accent)',
        color: 'var(--on-primary)',
        borderRadius: 2,
        fontFamily: 'var(--font-serif)',
        fontSize: Math.round(size * 0.5),
        fontWeight: 600,
        lineHeight: 1,
        boxShadow: 'inset 0 0 0 1px rgba(255, 255, 255, 0.22)',
      }}
    >
      学
    </span>
  );
});
