import type { SymbolAlertOverride } from '../../core';
import {
  ALLOWED_SLOPE_WINDOWS,
  MONITORED_INDEX_SYMBOLS,
  OPTIONAL_INDEX_SYMBOLS,
} from '../../shared/constants';
import { sanitizeSymbolThresholdRules } from '../../shared/thresholdRules';
import {
  MAX_WATCHLIST_IMPORT_ENTRIES,
  normalizeWatchlistSymbol,
  sanitizeWatchlistHighlightColor,
} from '../../shared/watchlistTransfer';
import type {
  SlopeWindowOption,
  SymbolThresholdRules,
  WatchlistAddInput,
  WatchlistHighlightColor,
  WatchlistImportIssue,
  WatchlistImportRequest,
  WatchlistImportResult,
  WatchlistItemRow,
  WatchlistThresholdOverride,
  WatchlistUpdateInput,
} from '../../shared/types';
import type { AppDatabase } from './database';

const THSCODE_REGEX = /^\d{6}\.(SH|SZ)$/;
const CORE_INDEX_SYMBOL_SET = new Set<string>(MONITORED_INDEX_SYMBOLS);
const OPTIONAL_INDEX_SYMBOL_SET = new Set<string>(OPTIONAL_INDEX_SYMBOLS);

export function normalizeThscode(raw: string): string {
  const normalized = raw.trim().toUpperCase();
  if (!THSCODE_REGEX.test(normalized)) {
    throw new Error(`无效的 A 股标的代码（仅支持沪深 6 位代码如 600519.SH / 300750.SZ）：${raw}`);
  }
  return normalized;
}

function assertNotManagedIndex(symbol: string): void {
  if (CORE_INDEX_SYMBOL_SET.has(symbol)) {
    throw new Error(`核心大盘指数 ${symbol} 由「设置 → 指数展示配置」统一管理，无需加入自选股`);
  }
  if (OPTIONAL_INDEX_SYMBOL_SET.has(symbol)) {
    throw new Error(`扩展指数 ${symbol} 请在「设置 → 指数展示配置」中开启，无需加入自选股`);
  }
}

function clampFinite(value: unknown, min: number, max: number, digits = 2): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const clamped = Math.max(min, Math.min(max, value));
  const factor = 10 ** digits;
  return Math.round(clamped * factor) / factor;
}

/** 清洗单股自定义阈值覆写；无有效覆写项时返回 null（跟随全局默认） */
export function sanitizeWatchlistThresholds(
  raw: WatchlistThresholdOverride | null | undefined
): WatchlistThresholdOverride | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: WatchlistThresholdOverride = {};

  if (
    typeof raw.slopeWindow === 'number' &&
    (ALLOWED_SLOPE_WINDOWS as readonly number[]).includes(raw.slopeWindow)
  ) {
    out.slopeWindow = raw.slopeWindow as SlopeWindowOption;
  }

  const surgeSlope = clampFinite(raw.surgeSlopeThreshold, 0.1, 50, 2);
  if (surgeSlope !== undefined) out.surgeSlopeThreshold = surgeSlope;

  const surgeMult = clampFinite(raw.surgeMultipleThreshold, 1.05, 20, 2);
  if (surgeMult !== undefined) out.surgeMultipleThreshold = surgeMult;

  if (typeof raw.shrinkSlopeThreshold === 'number' && Number.isFinite(raw.shrinkSlopeThreshold)) {
    const neg = raw.shrinkSlopeThreshold > 0 ? -raw.shrinkSlopeThreshold : raw.shrinkSlopeThreshold;
    const shrinkSlope = clampFinite(neg, -50, -0.1, 2);
    if (shrinkSlope !== undefined) out.shrinkSlopeThreshold = shrinkSlope;
  }

  const shrinkMult = clampFinite(raw.shrinkMultipleThreshold, 0.05, 0.95, 2);
  if (shrinkMult !== undefined) out.shrinkMultipleThreshold = shrinkMult;

  if (raw.matchMode === 'AND' || raw.matchMode === 'OR') {
    out.matchMode = raw.matchMode;
  }

  const cooldown = clampFinite(raw.cooldownMinutes, 1, 120, 0);
  if (cooldown !== undefined) out.cooldownMinutes = Math.round(cooldown);

  // 扩展价格与涨跌幅阈值规则（价格保留最多 4 位小数兼容场内 ETF/LOF，非法/非正值忽略）
  const priceAndPctRules = sanitizeSymbolThresholdRules(raw);
  if (priceAndPctRules) {
    if (priceAndPctRules.priceAbove !== undefined) out.priceAbove = priceAndPctRules.priceAbove;
    if (priceAndPctRules.priceBelow !== undefined) out.priceBelow = priceAndPctRules.priceBelow;
    if (priceAndPctRules.changePctAbove !== undefined) {
      out.changePctAbove = priceAndPctRules.changePctAbove;
    }
    if (priceAndPctRules.changePctBelow !== undefined) {
      out.changePctBelow = priceAndPctRules.changePctBelow;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}

/**
 * 仅提取急放/急缩告警引擎所需的单股覆写字段（严禁把价格/涨跌幅阈值规则透传污染 AlertEngine 的 SymbolAlertOverride）。
 */
function extractVolumeSlopeOverride(sanitized: WatchlistThresholdOverride): SymbolAlertOverride {
  return {
    ...(sanitized.slopeWindow !== undefined ? { slopeWindow: sanitized.slopeWindow } : {}),
    ...(sanitized.surgeSlopeThreshold !== undefined
      ? { surgeSlopeThreshold: sanitized.surgeSlopeThreshold }
      : {}),
    ...(sanitized.surgeMultipleThreshold !== undefined
      ? { surgeMultipleThreshold: sanitized.surgeMultipleThreshold }
      : {}),
    ...(sanitized.shrinkSlopeThreshold !== undefined
      ? { shrinkSlopeThreshold: sanitized.shrinkSlopeThreshold }
      : {}),
    ...(sanitized.shrinkMultipleThreshold !== undefined
      ? { shrinkMultipleThreshold: sanitized.shrinkMultipleThreshold }
      : {}),
    ...(sanitized.matchMode !== undefined ? { matchMode: sanitized.matchMode } : {}),
    ...(sanitized.cooldownMinutes !== undefined
      ? { cooldownMinutes: sanitized.cooldownMinutes }
      : {}),
  };
}

/**
 * 解析自选股自定义急缩放告警覆写配置（实盘调度器与复盘回放统一复用）：
 * 仅保留白名单合法急缩放字段并钳制越界值，自动剥离价格/涨跌幅阈值字段，绝不污染 AlertEngine。
 */
export function parseWatchlistAlertOverride(
  item: Pick<WatchlistItemRow, 'alertEnabled' | 'customThresholdsJson'>
): SymbolAlertOverride {
  const base: SymbolAlertOverride = { enabled: item.alertEnabled };
  if (!item.customThresholdsJson) return base;
  try {
    const parsed = JSON.parse(item.customThresholdsJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return base;
    }
    const sanitized = sanitizeWatchlistThresholds(parsed as WatchlistThresholdOverride);
    if (!sanitized) return base;
    return {
      ...extractVolumeSlopeOverride(sanitized),
      enabled: item.alertEnabled,
    };
  } catch {
    return base;
  }
}

/**
 * 解析自选股自定义价格/涨跌幅阈值提醒规则（与急缩放覆写解耦输出）。
 */
export function parseWatchlistThresholdRules(
  item: Pick<WatchlistItemRow, 'customThresholdsJson'>
): SymbolThresholdRules | null {
  if (!item.customThresholdsJson) return null;
  try {
    const parsed = JSON.parse(item.customThresholdsJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return sanitizeSymbolThresholdRules(parsed as WatchlistThresholdOverride);
  } catch {
    return null;
  }
}

/**
 * 自选股持久化管理服务（增、删、排序、单股告警开关与自定义阈值）。
 */
export class WatchlistService {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  list(): WatchlistItemRow[] {
    return this.db.getWatchlist();
  }

  add(input: WatchlistAddInput): WatchlistItemRow[] {
    const symbol = normalizeThscode(input.symbol);
    assertNotManagedIndex(symbol);
    const name = input.name.trim() || symbol;
    const existing = this.db.getWatchlist();
    const found = existing.find((item) => item.symbol === symbol);

    if (found) {
      this.db.upsertWatchlistItem({
        ...found,
        name,
      });
      return this.db.getWatchlist();
    }

    const maxOrder = existing.reduce((max, item) => Math.max(max, item.sortOrder), -1);
    this.db.upsertWatchlistItem({
      symbol,
      name,
      sortOrder: maxOrder + 1,
      alertEnabled: true,
      customThresholdsJson: null,
      highlightColor: null,
    });
    return this.db.getWatchlist();
  }

  /**
   * 批量添加 / 导入自选股：
   * - merge（默认）：保留现有顺序并追加新增标的，按需更新已存在标的的名称/提醒/阈值/高亮；
   * - replace：先清空现有列表再按条目顺序完整还原（需至少一条有效条目，避免误清空）；
   * - 核心/扩展指数、非法代码与重复条目会跳过并记录到 issues，绝不静默覆盖。
   */
  importEntries(request: WatchlistImportRequest): WatchlistImportResult {
    const rawEntries: unknown[] = Array.isArray(request?.entries) ? request.entries : [];
    if (rawEntries.length > MAX_WATCHLIST_IMPORT_ENTRIES) {
      throw new Error(`单次最多导入 ${MAX_WATCHLIST_IMPORT_ENTRIES} 条自选股`);
    }

    const issues: WatchlistImportIssue[] = [];
    const prepared: Array<{
      symbol: string;
      name?: string;
      alertEnabled?: boolean;
      customThresholds?: WatchlistThresholdOverride | null;
      highlightColor?: WatchlistHighlightColor | null;
    }> = [];
    const seen = new Set<string>();

    for (const rawItem of rawEntries) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        issues.push({ reason: '条目格式无效（应为对象）' });
        continue;
      }
      const raw = rawItem as Record<string, unknown>;
      const rawSymbol = typeof raw.symbol === 'string' ? raw.symbol : '';

      let symbol: string;
      try {
        symbol = normalizeWatchlistSymbol(rawSymbol);
        assertNotManagedIndex(symbol);
      } catch (err: unknown) {
        issues.push({
          symbol: rawSymbol || undefined,
          reason: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      if (seen.has(symbol)) {
        issues.push({ symbol, reason: `重复标的 ${symbol} 已忽略` });
        continue;
      }
      seen.add(symbol);

      const name =
        typeof raw.name === 'string' && raw.name.trim()
          ? raw.name.trim().slice(0, 60)
          : undefined;
      const alertEnabled = typeof raw.alertEnabled === 'boolean' ? raw.alertEnabled : undefined;

      let customThresholds: WatchlistThresholdOverride | null | undefined;
      if (Object.prototype.hasOwnProperty.call(raw, 'customThresholds')) {
        const rawThresholds = raw.customThresholds;
        if (rawThresholds === null) {
          customThresholds = null;
        } else if (rawThresholds && typeof rawThresholds === 'object' && !Array.isArray(rawThresholds)) {
          customThresholds = sanitizeWatchlistThresholds(
            rawThresholds as WatchlistThresholdOverride
          );
        } else {
          issues.push({ symbol, reason: '自定义阈值格式无效，已忽略该字段' });
        }
      }

      let highlightColor: WatchlistHighlightColor | null | undefined;
      if (Object.prototype.hasOwnProperty.call(raw, 'highlightColor')) {
        if (raw.highlightColor === null || raw.highlightColor === undefined) {
          highlightColor = null;
        } else {
          const sanitizedColor = sanitizeWatchlistHighlightColor(raw.highlightColor);
          if (sanitizedColor) {
            highlightColor = sanitizedColor;
          } else {
            issues.push({
              symbol,
              reason: `未知的高亮颜色 ${String(raw.highlightColor)}，已忽略该字段`,
            });
          }
        }
      }

      prepared.push({ symbol, name, alertEnabled, customThresholds, highlightColor });
    }

    const existing = this.db.getWatchlist();
    const mode = request?.mode === 'replace' ? 'replace' : 'merge';
    const updateExisting = request?.updateExisting !== false;
    let added = 0;
    let updated = 0;
    let skipped = 0;

    if (mode === 'replace') {
      if (prepared.length === 0) {
        return { list: existing, added, updated, skipped, issues };
      }
      for (const item of existing) {
        this.db.removeWatchlistItem(item.symbol);
      }
      prepared.forEach((entry, index) => {
        this.db.upsertWatchlistItem({
          symbol: entry.symbol,
          name: entry.name ?? entry.symbol,
          sortOrder: index,
          alertEnabled: entry.alertEnabled ?? true,
          customThresholdsJson: entry.customThresholds ? JSON.stringify(entry.customThresholds) : null,
          highlightColor: entry.highlightColor ?? null,
        });
        added += 1;
      });
      return { list: this.db.getWatchlist(), added, updated, skipped, issues };
    }

    const bySymbol = new Map(existing.map((item) => [item.symbol, item] as const));
    let nextOrder = existing.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1;

    for (const entry of prepared) {
      const target = bySymbol.get(entry.symbol);
      if (target) {
        if (!updateExisting) {
          skipped += 1;
          continue;
        }
        const nextName = entry.name ?? target.name;
        const nextAlertEnabled = entry.alertEnabled ?? target.alertEnabled;
        const nextThresholdsJson =
          entry.customThresholds !== undefined
            ? entry.customThresholds
              ? JSON.stringify(entry.customThresholds)
              : null
            : target.customThresholdsJson;
        const nextHighlightColor =
          entry.highlightColor !== undefined
            ? entry.highlightColor
            : (sanitizeWatchlistHighlightColor(target.highlightColor) ?? null);
        const changed =
          nextName !== target.name ||
          nextAlertEnabled !== target.alertEnabled ||
          nextThresholdsJson !== target.customThresholdsJson ||
          nextHighlightColor !== (target.highlightColor ?? null);
        if (!changed) {
          skipped += 1;
          continue;
        }
        const nextRow: WatchlistItemRow = {
          ...target,
          name: nextName,
          alertEnabled: nextAlertEnabled,
          customThresholdsJson: nextThresholdsJson,
          highlightColor: nextHighlightColor,
        };
        this.db.upsertWatchlistItem(nextRow);
        bySymbol.set(entry.symbol, nextRow);
        updated += 1;
      } else {
        const newRow: WatchlistItemRow = {
          symbol: entry.symbol,
          name: entry.name ?? entry.symbol,
          sortOrder: nextOrder,
          alertEnabled: entry.alertEnabled ?? true,
          customThresholdsJson: entry.customThresholds ? JSON.stringify(entry.customThresholds) : null,
          highlightColor: entry.highlightColor ?? null,
        };
        this.db.upsertWatchlistItem(newRow);
        bySymbol.set(entry.symbol, newRow);
        nextOrder += 1;
        added += 1;
      }
    }

    return { list: this.db.getWatchlist(), added, updated, skipped, issues };
  }

  remove(rawSymbol: string): WatchlistItemRow[] {
    const symbol = rawSymbol.trim().toUpperCase();
    this.db.removeWatchlistItem(symbol);

    const remaining = this.db.getWatchlist();
    remaining.forEach((item, index) => {
      if (item.sortOrder !== index) {
        this.db.upsertWatchlistItem({ ...item, sortOrder: index });
      }
    });
    return this.db.getWatchlist();
  }

  reorder(orderedSymbols: readonly string[]): WatchlistItemRow[] {
    const existing = this.db.getWatchlist();
    const bySymbol = new Map<string, WatchlistItemRow>();
    for (const item of existing) {
      bySymbol.set(item.symbol, item);
    }

    const nextList: WatchlistItemRow[] = [];
    const seen = new Set<string>();

    for (const raw of orderedSymbols) {
      const sym = raw.trim().toUpperCase();
      const item = bySymbol.get(sym);
      if (item && !seen.has(sym)) {
        seen.add(sym);
        nextList.push(item);
      }
    }

    // 保留未出现在 orderedSymbols 中的既有条目，避免误丢数据
    for (const item of existing) {
      if (!seen.has(item.symbol)) {
        nextList.push(item);
      }
    }

    nextList.forEach((item, index) => {
      this.db.upsertWatchlistItem({
        ...item,
        sortOrder: index,
      });
    });

    return this.db.getWatchlist();
  }

  update(input: WatchlistUpdateInput): WatchlistItemRow[] {
    const symbol = input.symbol.trim().toUpperCase();
    const existing = this.db.getWatchlist();
    const target = existing.find((item) => item.symbol === symbol);
    if (!target) {
      throw new Error(`自选股中未找到标的：${symbol}`);
    }

    let nextThresholdsJson = target.customThresholdsJson;
    if (input.customThresholds !== undefined) {
      const sanitized = sanitizeWatchlistThresholds(input.customThresholds);
      nextThresholdsJson = sanitized ? JSON.stringify(sanitized) : null;
    }

    const nextHighlightColor =
      input.highlightColor !== undefined
        ? sanitizeWatchlistHighlightColor(input.highlightColor)
        : (sanitizeWatchlistHighlightColor(target.highlightColor) ?? null);

    this.db.upsertWatchlistItem({
      ...target,
      alertEnabled:
        typeof input.alertEnabled === 'boolean' ? input.alertEnabled : target.alertEnabled,
      customThresholdsJson: nextThresholdsJson,
      highlightColor: nextHighlightColor,
    });
    return this.db.getWatchlist();
  }
}
