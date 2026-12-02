import React from 'react';

interface SkeletonProps {
  className?: string;
  style?: React.CSSProperties;
}

export const Skeleton = React.memo(function Skeleton({ className = '', style }: SkeletonProps) {
  return <div aria-hidden="true" className={`skeleton ${className}`} style={style} />;
});
