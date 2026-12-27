import React from 'react';
import { Mic } from 'lucide-react';
import { APP_NAME, BRAND_WORDMARK } from '../config/brand';

type BrandMarkSize = 'sm' | 'md' | 'lg';

interface BrandMarkProps {
  size?: BrandMarkSize;
  /** `onDark` forces the night-room colours (used on the always-dark auth panel). */
  tone?: 'auto' | 'onDark';
  /** Hide the wordmark and keep only the icon tile (the tile then carries the name for assistive tech). */
  iconOnly?: boolean;
  className?: string;
}

const TILE: Record<BrandMarkSize, string> = {
  sm: 'w-5 h-5 rounded-md',
  md: 'w-9 h-9 rounded-[10px]',
  lg: 'w-10 h-10 rounded-xl',
};
const ICON: Record<BrandMarkSize, number> = { sm: 12, md: 18, lg: 22 };
const TEXT: Record<BrandMarkSize, string> = { sm: 'text-xs', md: 'text-base', lg: 'text-[19px]' };

/** Product logo: microphone tile plus the two-tone wordmark, both driven by config/brand.ts. */
const BrandMark: React.FC<BrandMarkProps> = ({ size = 'md', tone = 'auto', iconOnly = false, className = '' }) => {
  const onDark = tone === 'onDark';
  const tile = onDark
    ? 'bg-future-violet text-future-bg'
    : 'bg-primary-600 text-white dark:bg-future-violet dark:text-future-bg';
  const lead = onDark ? 'text-future-text' : 'text-mentor-text dark:text-future-text';
  const accent = onDark ? 'text-future-violet' : 'text-primary-600 dark:text-future-violet';

  return (
    <span className={`inline-flex items-center gap-2.5 min-w-0 ${className}`}>
      <span
        className={`${TILE[size]} ${tile} flex items-center justify-center shrink-0`}
        {...(iconOnly ? { role: 'img', 'aria-label': APP_NAME } : { 'aria-hidden': true })}
      >
        <Mic size={ICON[size]} strokeWidth={2.25} aria-hidden="true" />
      </span>
      {!iconOnly && (
        <span className={`${TEXT[size]} font-extrabold tracking-tight truncate ${lead}`}>
          {BRAND_WORDMARK.lead}
          <span className={accent}>{BRAND_WORDMARK.accent}</span>
        </span>
      )}
    </span>
  );
};

export default BrandMark;
