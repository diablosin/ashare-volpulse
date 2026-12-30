import type {
  WatchlistExportEntry,
  WatchlistHighlightColor,
  WatchlistImportEntry,
  WatchlistImportIssue,
  WatchlistItemRow,
  WatchlistThresholdOverride,
} from './types';

/** 单次导入 / 批量添加的最大条目数（防止 IPC 大载荷与高频搜索） */
export const MAX_WATCHLIST_IMPORT_ENTRIES = 500;

export interface WatchlistHighlightMeta {
  label: string;
  /** 主强调色（星标 / 左边框） */
  color: string;
  /** 行背景色 */
  background: string;
  /** 边框色 */
  border: string;
}

export const WATCHLIST_HIGHLIGHT_COLORS = ['gold', 'blue', 'purple', 'cyan'] as const;

export const WATCHLIST_HIGHLIGHT_META: Record<WatchlistHighlightColor, WatchlistHighlightMeta> = {
  gold: {
    label: '金色',
    color: '#f0c050',
    background: 'rgba(240, 192, 80, 0.12)',
    border: 'rgba(240, 192, 80, 0.55)',
  },
  blue: {
    label: '蓝色',
    color: '#58a6ff',
    background: 'rgba(88, 166, 255, 0.12)',
    border: 'rgba(88, 166, 255, 0.55)',
  },
  purple: {
    label: '紫色',
    color: '#bc8cff',
    background: 'rgba(188, 140, 255, 0.13)',
    border: 'rgba(188, 140, 255, 0.55)',
  },
  cyan: {
    label: '青色',
    color: '#39c5cf',
    background: 'rgba(57, 197, 207, 0.12)',
    border: 'rgba(57, 197, 207, 0.55)',
  },
};

export function isWatchlistHighlightColor(value: unknown): value is WatchlistHighlightColor {
  return (
    value === 'gold' || value === 'blue' || value === 'purple' || value === 'cyan'
  );
}

/** 合法高亮颜色原样返回，其余（含 null / 非法值）统一为 null（不高亮） */
export function sanitizeWatchlistHighlightColor(value: unknown): WatchlistHighlightColor | null {
  return isWatchlistHighlightColor(value) ? value : null;
}

const SYMBOL_SUFFIX_REGEX = /^(\d{6})\.(SH|SZ)$/i;
const SYMBOL_PREFIX_REGEX = /^(SH|SZ)\.?(\d{6})$/i;
const SYMBOL_TRAILING_EXCHANGE_REGEX = /^(\d{6})(SH|SZ)$/i;

/**
 * 规范化自选股代码：支持 `600519` / `600519.SH` / `sh600519` / `600519SH`。
 * 纯 6 位代码按沪深代码段推断交易所（沪市 5/6 开头，深市 0/1/2/3 开头；北证与 B 股请显式声明）。
 */
export function normalizeWatchlistSymbol(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    throw new Error('标的代码不能为空');
  }

  const suffixMatch = SYMBOL_SUFFIX_REGEX.exec(trimmed);
  if (suffixMatch) {
    return `${suffixMatch[1]}.${suffixMatch[2].toUpperCase()}`;
  }

  const prefixMatch = SYMBOL_PREFIX_REGEX.exec(trimmed);
  if (prefixMatch) {
    return `${prefixMatch[2]}.${prefixMatch[1].toUpperCase()}`;
  }

  const trailingMatch = SYMBOL_TRAILING_EXCHANGE_REGEX.exec(trimmed);
  if (trailingMatch) {
    return `${trailingMatch[1]}.${trailingMatch[2].toUpperCase()}`;
  }

  if (/^\d{6}$/.test(trimmed)) {
    const first = trimmed[0];
    if (first === '5' || first === '6') return `${trimmed}.SH`;
    if (first === '0' || first === '1' || first === '2' || first === '3') return `${trimmed}.SZ`;
    throw new Error(
      `无法推断 ${trimmed} 所属交易所（仅支持沪市 5/6 与深市 0/1/2/3 开头代码），请显式写成 ${trimmed}.SH 或 ${trimmed}.SZ`
    );
  }

  throw new Error(`无效的沪深标的代码（示例：600519.SH、300750.SZ、588170）`);
}

export interface WatchlistImportParseResult {
  entries: WatchlistImportEntry[];
  issues: WatchlistImportIssue[];
}

interface PayloadObject {
  [key: string]: unknown;
}

function isPlainObject(value: unknown): value is PayloadObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeImportThresholds(
  raw: unknown
): WatchlistThresholdOverride | null | 'INVALID' {
  if (raw === null) return null;
  if (!isPlainObject(raw)) return 'INVALID';
  return raw as WatchlistThresholdOverride;
}

function normalizeImportEntry(
  payload: unknown,
  issues: WatchlistImportIssue[],
  context: { line?: number; raw?: string }
): WatchlistImportEntry | null {
  if (typeof payload === 'string') {
    try {
      return { symbol: normalizeWatchlistSymbol(payload) };
    } catch (err: unknown) {
      issues.push({
        ...context,
        symbol: payload,
        reason: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  if (!isPlainObject(payload)) {
    issues.push({ ...context, reason: '条目格式无效（应为标的代码字符串或对象）' });
    return null;
  }

  const rawSymbol = payload.symbol ?? payload.code ?? payload.ticker;
  if (typeof rawSymbol !== 'string' || !rawSymbol.trim()) {
    issues.push({ ...context, reason: '缺少标的代码 symbol' });
    return null;
  }

  let symbol: string;
  try {
    symbol = normalizeWatchlistSymbol(rawSymbol);
  } catch (err: unknown) {
    issues.push({
      ...context,
      symbol: rawSymbol,
      reason: err instanceof Error ? err.message : String(err),
    });
    return null;
  }

  const entry: WatchlistImportEntry = { symbol };

  if (typeof payload.name === 'string' && payload.name.trim()) {
    entry.name = payload.name.trim().slice(0, 60);
  }
  if (typeof payload.alertEnabled === 'boolean') {
    entry.alertEnabled = payload.alertEnabled;
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'customThresholds')) {
    const thresholds = sanitizeImportThresholds(payload.customThresholds);
    if (thresholds === 'INVALID') {
      issues.push({ ...context, symbol, reason: '自定义阈值格式无效，已忽略该字段' });
    } else {
      entry.customThresholds = thresholds;
    }
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'highlightColor')) {
    const rawColor = payload.highlightColor;
    if (rawColor === null || rawColor === undefined) {
      entry.highlightColor = null;
    } else if (isWatchlistHighlightColor(rawColor)) {
      entry.highlightColor = rawColor;
    } else {
      issues.push({ ...context, symbol, reason: `未知的高亮颜色 ${String(rawColor)}，已忽略该字段` });
    }
  }

  return entry;
}

function mergeEntries(
  entries: WatchlistImportEntry[],
  bySymbol: Map<string, WatchlistImportEntry>,
  issues: WatchlistImportIssue[],
  entry: WatchlistImportEntry,
  context: { line?: number }
): void {
  const existing = bySymbol.get(entry.symbol);
  if (existing) {
    if (entry.name !== undefined) existing.name = entry.name;
    if (entry.alertEnabled !== undefined) existing.alertEnabled = entry.alertEnabled;
    if (entry.customThresholds !== undefined) existing.customThresholds = entry.customThresholds;
    if (entry.highlightColor !== undefined) existing.highlightColor = entry.highlightColor;
    issues.push({
      line: context.line,
      symbol: entry.symbol,
      reason: `重复标的 ${entry.symbol} 已合并为一条`,
    });
    return;
  }
  bySymbol.set(entry.symbol, entry);
  entries.push(entry);
}

function splitDelimitedLine(line: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' || ch === '\u201c' || ch === '\u201d') {
      if (inQuotes && ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && (ch === ',' || ch === '，' || ch === ';' || ch === '；' || ch === '\t')) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current.trim());
  return parts;
}

function splitImportLine(line: string): string[] {
  if (/[,，;；\t]/.test(line)) {
    return splitDelimitedLine(line).filter((part) => part.length > 0);
  }
  return line
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
}

function isHeaderLine(parts: readonly string[]): boolean {
  if (parts.length === 0) return false;
  const first = parts[0].toLowerCase();
  if (!['symbol', 'code', '代码', '标的', '股票代码', '名称'].includes(first)) return false;
  if (parts.length === 1) return first === 'symbol' || first === 'code' || first === '代码';
  const second = parts[1].toLowerCase();
  return ['name', '名称', '简称', '股票名称'].includes(second);
}

function parsePlainTextImport(text: string): WatchlistImportParseResult {
  const entries: WatchlistImportEntry[] = [];
  const issues: WatchlistImportIssue[] = [];
  const bySymbol = new Map<string, WatchlistImportEntry>();

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const lineNo = index + 1;
    const rawLine = lines[index].replace(/^\uFEFF/, '');
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;

    const parts = splitImportLine(trimmed);
    if (parts.length === 0) continue;
    if (isHeaderLine(parts)) continue;

    const rawSymbol = parts[0].replace(/^[-*•]\s*/, '').trim();
    let symbol: string;
    try {
      symbol = normalizeWatchlistSymbol(rawSymbol);
    } catch (err: unknown) {
      issues.push({
        line: lineNo,
        symbol: rawSymbol,
        raw: trimmed,
        reason: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const name = parts.slice(1).join(' ').trim().slice(0, 60);
    const entry: WatchlistImportEntry = name ? { symbol, name } : { symbol };
    mergeEntries(entries, bySymbol, issues, entry, { line: lineNo });
  }

  return { entries, issues };
}

function parseJsonImport(text: string): WatchlistImportParseResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  const issues: WatchlistImportIssue[] = [];
  const entries: WatchlistImportEntry[] = [];
  const bySymbol = new Map<string, WatchlistImportEntry>();

  let rawItems: unknown;
  if (Array.isArray(parsed)) {
    rawItems = parsed;
  } else if (isPlainObject(parsed) && Array.isArray(parsed.items)) {
    rawItems = parsed.items;
  } else {
    issues.push({ reason: 'JSON 缺少 items 数组（应为导出的自选股 JSON 或标的代码数组）' });
    return { entries, issues };
  }

  (rawItems as unknown[]).forEach((item, index) => {
    const entry = normalizeImportEntry(item, issues, { line: index + 1 });
    if (entry) {
      mergeEntries(entries, bySymbol, issues, entry, { line: index + 1 });
    }
  });

  return { entries, issues };
}

/**
 * 解析纯文本或导出 JSON：纯文本每行支持 `600519`、`600519.SH 贵州茅台`、CSV `代码,名称`；
 * JSON 支持导出的 `{ version, items }` 对象或条目数组，保留提醒开关 / 自定义阈值 / 高亮颜色。
 */
export function parseWatchlistImportText(text: string): WatchlistImportParseResult {
  const trimmed = text.trim();
  if (!trimmed) return { entries: [], issues: [] };

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const jsonResult = parseJsonImport(trimmed);
    if (jsonResult) return jsonResult;
    return {
      entries: [],
      issues: [{ reason: 'JSON 解析失败：请确认粘贴的是有效的导出备份或条目数组' }],
    };
  }
  return parsePlainTextImport(text);
}

function parseThresholdsJson(json: string | null | undefined): WatchlistThresholdOverride | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    return isPlainObject(parsed) ? (parsed as WatchlistThresholdOverride) : null;
  } catch {
    return null;
  }
}

/** 序列化自选股为可完整还原的 JSON 备份（保留手动顺序、提醒开关、阈值与高亮） */
export function serializeWatchlistExport(
  rows: readonly WatchlistItemRow[],
  exportedAt: Date = new Date()
): string {
  const items: WatchlistExportEntry[] = rows.map((row) => ({
    symbol: row.symbol,
    name: row.name,
    alertEnabled: row.alertEnabled,
    customThresholds: parseThresholdsJson(row.customThresholdsJson),
    highlightColor: sanitizeWatchlistHighlightColor(row.highlightColor),
  }));
  return JSON.stringify(
    {
      version: 1,
      exportedAt: exportedAt.toISOString(),
      items,
    },
    null,
    2
  );
}

/** 生成带本地时间戳的导出默认文件名 */
export function buildWatchlistExportFileName(date: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `volpulse-watchlist-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}.json`;
}

export type WatchlistEdge = 'top' | 'bottom';

/** 将指定标的移到首位或末位，不修改原数组 */
export function moveSymbolToEdge(
  symbols: readonly string[],
  symbol: string,
  edge: WatchlistEdge
): string[] {
  if (!symbols.includes(symbol)) return [...symbols];
  const remaining = symbols.filter((item) => item !== symbol);
  if (edge === 'top') {
    remaining.unshift(symbol);
  } else {
    remaining.push(symbol);
  }
  return remaining;
}

export type WatchlistQuickSortMode = 'symbol' | 'name' | 'changePct' | 'turnover';

export interface WatchlistSortMetric {
  changePct: number | null;
  turnover: number | null;
}

function compareNullableNumberDesc(a: number | null, b: number | null): number {
  const aValid = typeof a === 'number' && Number.isFinite(a);
  const bValid = typeof b === 'number' && Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  return b - a;
}

/**
 * 快速排序：按代码 / 名称升序，或按涨幅 / 成交额降序（无行情数据的标的始终排在末尾，同值按代码升序稳定兜底）。
 */
export function sortWatchlistSymbols(
  rows: readonly Pick<WatchlistItemRow, 'symbol' | 'name'>[],
  metrics: ReadonlyMap<string, WatchlistSortMetric>,
  mode: WatchlistQuickSortMode
): string[] {
  const list = rows.map((row) => ({ symbol: row.symbol, name: row.name }));
  const bySymbol = (a: { symbol: string }, b: { symbol: string }): number =>
    a.symbol.localeCompare(b.symbol, undefined, { numeric: true });

  list.sort((a, b) => {
    let primary = 0;
    if (mode === 'symbol') {
      primary = bySymbol(a, b);
    } else if (mode === 'name') {
      primary = a.name.localeCompare(b.name, 'zh-CN') || bySymbol(a, b);
    } else if (mode === 'changePct') {
      primary =
        compareNullableNumberDesc(
          metrics.get(a.symbol)?.changePct ?? null,
          metrics.get(b.symbol)?.changePct ?? null
        ) || bySymbol(a, b);
    } else {
      primary =
        compareNullableNumberDesc(
          metrics.get(a.symbol)?.turnover ?? null,
          metrics.get(b.symbol)?.turnover ?? null
        ) || bySymbol(a, b);
    }
    return primary;
  });

  return list.map((row) => row.symbol);
}
