import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WatchlistPanel } from '../../src/renderer/src/detail/WatchlistPanel';
import { getWatchlistHighlightStyle } from '../../src/renderer/src/utils/watchlistHighlight';
import type { WatchlistItemRow } from '../../src/shared/types';

const rows: WatchlistItemRow[] = [
  {
    symbol: '600519.SH',
    name: '贵州茅台',
    sortOrder: 0,
    alertEnabled: true,
    customThresholdsJson: null,
    highlightColor: 'gold',
  },
  {
    symbol: '300750.SZ',
    name: '宁德时代',
    sortOrder: 1,
    alertEnabled: false,
    customThresholdsJson: null,
    highlightColor: null,
  },
];

describe('WatchlistPanel management additions', () => {
  it('renders quick sort, pin-to-edge, highlight selector, batch import and export controls', () => {
    const html = renderToStaticMarkup(
      createElement(WatchlistPanel, {
        watchlistRows: rows,
        market: null,
        globalConfig: null,
        onWatchlistChanged: vi.fn(),
        onJumpToChart: vi.fn(),
      })
    );

    for (const label of [
      '快速排序',
      '代码',
      '名称',
      '涨幅↓',
      '成交额↓',
      '批量添加 / 导入',
      '导出 JSON',
      '置顶',
      '置底',
      '高亮设置',
      '不高亮',
      '★ 金色',
      '★ 蓝色',
      '★ 紫色',
      '★ 青色',
    ]) {
      expect(html).toContain(label);
    }

    expect(html).toContain('watchlist-manage-row-highlighted');
    expect(html).toContain('--wl-highlight');
    expect(html).toContain('贵州茅台');
  });

  it('maps highlight colors to CSS variable styles and ignores unknown values', () => {
    const style = getWatchlistHighlightStyle('gold') as Record<string, string> | undefined;
    expect(style?.['--wl-highlight']).toBe('#f0c050');
    expect(style?.['--wl-highlight-bg']).toContain('rgba(240, 192, 80');
    expect(getWatchlistHighlightStyle(null)).toBeUndefined();
    expect(getWatchlistHighlightStyle('neon' as never)).toBeUndefined();
  });
});
