import { describe, expect, it } from 'vitest';
import {
  buildWatchlistExportFileName,
  moveSymbolToEdge,
  normalizeWatchlistSymbol,
  parseWatchlistImportText,
  serializeWatchlistExport,
  sortWatchlistSymbols,
  type WatchlistSortMetric,
} from '../../src/shared/watchlistTransfer';
import type { WatchlistItemRow } from '../../src/shared/types';

describe('watchlistTransfer helpers', () => {
  it('normalizes 6-digit, suffix, prefix and trailing-exchange symbols while rejecting BJ codes', () => {
    expect(normalizeWatchlistSymbol('600519')).toBe('600519.SH');
    expect(normalizeWatchlistSymbol('588170')).toBe('588170.SH');
    expect(normalizeWatchlistSymbol('300750')).toBe('300750.SZ');
    expect(normalizeWatchlistSymbol('159915')).toBe('159915.SZ');
    expect(normalizeWatchlistSymbol('sh600519')).toBe('600519.SH');
    expect(normalizeWatchlistSymbol('SZ300750')).toBe('300750.SZ');
    expect(normalizeWatchlistSymbol('600519sh')).toBe('600519.SH');
    expect(normalizeWatchlistSymbol(' 000001.sh ')).toBe('000001.SH');

    expect(() => normalizeWatchlistSymbol('830799')).toThrow(/交易所/);
    expect(() => normalizeWatchlistSymbol('abc')).toThrow(/无效/);
    expect(() => normalizeWatchlistSymbol('')).toThrow(/不能为空/);
  });

  it('parses plain text lists with headers, CSV quoting, comments, dedupe and invalid line issues', () => {
    const text = [
      '# 我的自选股',
      '代码,名称',
      '600519,贵州茅台',
      '300750.SZ 宁德时代',
      '159915',
      '"588170.SH","科创半导体ETF"',
      '600519 贵州茅台(龙头)',
      'bad-code',
      '830799',
      '',
    ].join('\n');

    const parsed = parseWatchlistImportText(text);
    expect(parsed.entries).toEqual([
      { symbol: '600519.SH', name: '贵州茅台(龙头)' },
      { symbol: '300750.SZ', name: '宁德时代' },
      { symbol: '159915.SZ' },
      { symbol: '588170.SH', name: '科创半导体ETF' },
    ]);
    expect(parsed.issues).toHaveLength(3);
    expect(parsed.issues[0].reason).toContain('重复标的 600519.SH');
    expect(parsed.issues[1]).toMatchObject({ line: 8, symbol: 'bad-code' });
    expect(parsed.issues[2]).toMatchObject({ line: 9, symbol: '830799' });
  });

  it('round-trips exported watchlist JSON preserving alert/threshold/highlight settings', () => {
    const rows: WatchlistItemRow[] = [
      {
        symbol: '600519.SH',
        name: '贵州茅台',
        sortOrder: 0,
        alertEnabled: false,
        customThresholdsJson: JSON.stringify({ priceAbove: 1500.5, changePctAbove: 3.2 }),
        highlightColor: 'gold',
      },
      {
        symbol: '300750.SZ',
        name: '宁德时代',
        sortOrder: 1,
        alertEnabled: true,
        customThresholdsJson: null,
        highlightColor: null,
      },
    ];
    const exportedAt = new Date(2026, 11, 30, 9, 5, 7);
    const json = serializeWatchlistExport(rows, exportedAt);
    const payload = JSON.parse(json) as {
      version: number;
      exportedAt: string;
      items: Array<Record<string, unknown>>;
    };
    expect(payload.version).toBe(1);
    expect(payload.exportedAt).toBe(exportedAt.toISOString());
    expect(payload.items[0]).toEqual({
      symbol: '600519.SH',
      name: '贵州茅台',
      alertEnabled: false,
      customThresholds: { priceAbove: 1500.5, changePctAbove: 3.2 },
      highlightColor: 'gold',
    });

    const parsed = parseWatchlistImportText(json);
    expect(parsed.issues).toEqual([]);
    expect(parsed.entries).toEqual([
      {
        symbol: '600519.SH',
        name: '贵州茅台',
        alertEnabled: false,
        customThresholds: { priceAbove: 1500.5, changePctAbove: 3.2 },
        highlightColor: 'gold',
      },
      {
        symbol: '300750.SZ',
        name: '宁德时代',
        alertEnabled: true,
        customThresholds: null,
        highlightColor: null,
      },
    ]);
    expect(buildWatchlistExportFileName(exportedAt)).toBe(
      'volpulse-watchlist-20261230-090507.json'
    );
  });

  it('reports invalid JSON and ignores unknown highlight colors without dropping the entry', () => {
    expect(parseWatchlistImportText('{broken').issues[0].reason).toContain('JSON 解析失败');

    const parsed = parseWatchlistImportText(
      JSON.stringify({
        version: 1,
        items: [
          { symbol: '600519', name: '贵州茅台', highlightColor: 'neon' },
          { code: 'sh588170', highlightColor: 'cyan', customThresholds: 123 },
          { name: '缺少代码' },
        ],
      })
    );
    expect(parsed.entries).toEqual([
      { symbol: '600519.SH', name: '贵州茅台' },
      { symbol: '588170.SH', highlightColor: 'cyan' },
    ]);
    expect(parsed.issues.map((issue) => issue.reason)).toEqual([
      '未知的高亮颜色 neon，已忽略该字段',
      '自定义阈值格式无效，已忽略该字段',
      '缺少标的代码 symbol',
    ]);
  });

  it('moves symbols to top/bottom and sorts by symbol, name, changePct and turnover', () => {
    const base = ['A', 'B', 'C'];
    expect(moveSymbolToEdge(base, 'C', 'top')).toEqual(['C', 'A', 'B']);
    expect(moveSymbolToEdge(base, 'A', 'bottom')).toEqual(['B', 'C', 'A']);
    expect(moveSymbolToEdge(base, 'Z', 'top')).toEqual(['A', 'B', 'C']);
    expect(moveSymbolToEdge(base, 'A', 'bottom')).not.toBe(base);

    const rows = [
      { symbol: '300750.SZ', name: '宁德时代' },
      { symbol: '002594.SZ', name: '比亚迪' },
      { symbol: '600519.SH', name: '贵州茅台' },
      { symbol: '000001.SZ', name: '平安银行' },
    ];
    const metrics = new Map<string, WatchlistSortMetric>([
      ['300750.SZ', { changePct: -1.2, turnover: 3_000 }],
      ['002594.SZ', { changePct: 2.5, turnover: 1_000 }],
      ['600519.SH', { changePct: 2.5, turnover: 5_000 }],
      ['000001.SZ', { changePct: null, turnover: null }],
    ]);

    expect(sortWatchlistSymbols(rows, metrics, 'symbol')).toEqual([
      '000001.SZ',
      '002594.SZ',
      '300750.SZ',
      '600519.SH',
    ]);
    expect(sortWatchlistSymbols(rows, metrics, 'name')).toEqual([
      '002594.SZ',
      '600519.SH',
      '300750.SZ',
      '000001.SZ',
    ]);
    expect(sortWatchlistSymbols(rows, metrics, 'changePct')).toEqual([
      '002594.SZ',
      '600519.SH',
      '300750.SZ',
      '000001.SZ',
    ]);
    expect(sortWatchlistSymbols(rows, metrics, 'turnover')).toEqual([
      '600519.SH',
      '300750.SZ',
      '002594.SZ',
      '000001.SZ',
    ]);
  });
});
