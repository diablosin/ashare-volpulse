import type { CSSProperties } from 'react';
import {
  WATCHLIST_HIGHLIGHT_META,
  isWatchlistHighlightColor,
} from '../../../shared/watchlistTransfer';
import type { WatchlistHighlightColor } from '../../../shared/types';

/** 生成自选股高亮 CSS 变量样式（无效/空颜色返回 undefined，不注入样式） */
export function getWatchlistHighlightStyle(
  color: WatchlistHighlightColor | null | undefined
): CSSProperties | undefined {
  if (!isWatchlistHighlightColor(color)) return undefined;
  const meta = WATCHLIST_HIGHLIGHT_META[color];
  return {
    '--wl-highlight': meta.color,
    '--wl-highlight-bg': meta.background,
    '--wl-highlight-border': meta.border,
  } as CSSProperties;
}
