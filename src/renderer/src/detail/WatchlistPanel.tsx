import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { DEFAULT_ALERT_CONFIG } from '../../../core/alertEngine';
import { MONITORED_INDEX_SYMBOLS, OPTIONAL_INDEX_SYMBOLS } from '../../../shared/constants';
import {
  parseOptionalChangePctAboveInput,
  parseOptionalChangePctBelowInput,
  parseOptionalPriceInput,
} from '../../../shared/thresholdRules';
import {
  WATCHLIST_HIGHLIGHT_COLORS,
  WATCHLIST_HIGHLIGHT_META,
  moveSymbolToEdge,
  parseWatchlistImportText,
  sortWatchlistSymbols,
  type WatchlistQuickSortMode,
  type WatchlistSortMetric,
} from '../../../shared/watchlistTransfer';
import type {
  AlertMatchModeType,
  MarketDashboardState,
  MonitorConfig,
  SlopeWindowOption,
  TickerSearchResult,
  WatchlistHighlightColor,
  WatchlistImportResult,
  WatchlistItemRow,
  WatchlistThresholdOverride,
} from '../../../shared/types';
import {
  formatPrice,
  formatSignedPct,
  formatTurnover,
  formatVolumeState,
  getSignedToneClass,
  resolveSymbolChangePct,
  resolveSymbolPrice,
  resolveSymbolTurnover,
} from '../utils/format';
import { getWatchlistHighlightStyle } from '../utils/watchlistHighlight';

const CORE_INDEX_SYMBOL_SET = new Set<string>(MONITORED_INDEX_SYMBOLS);
const OPTIONAL_INDEX_SYMBOL_SET = new Set<string>(OPTIONAL_INDEX_SYMBOLS);

export interface WatchlistPanelProps {
  watchlistRows: readonly WatchlistItemRow[];
  market: MarketDashboardState | null;
  globalConfig: MonitorConfig | null;
  onWatchlistChanged: (rows: WatchlistItemRow[]) => void;
  onJumpToChart: (symbol: string) => void;
  onModalOpenChange?: (open: boolean) => void;
}

function parseOverride(json: string | null): WatchlistThresholdOverride {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as WatchlistThresholdOverride;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function formatSourceLabel(source: string): string {
  switch (source) {
    case 'custom':
      return '自定义源';
    case 'hithink':
      return '同花顺';
    case 'eastmoney':
      return '东财';
    case 'tencent':
      return '腾讯';
    default:
      return source;
  }
}

export interface ThresholdDraft {
  symbol: string;
  name: string;
  slopeWindow: '' | '3' | '5' | '10';
  surgeSlopeThreshold: string;
  surgeMultipleThreshold: string;
  shrinkSlopeThreshold: string;
  shrinkMultipleThreshold: string;
  matchMode: '' | AlertMatchModeType;
  cooldownMinutes: string;
  priceAbove: string;
  priceBelow: string;
  changePctAbove: string;
  changePctBelow: string;
}

export type WatchlistDraftValidationResult =
  | { ok: true; payload: WatchlistThresholdOverride | null }
  | { ok: false; error: string };

/** 校验单股自定义阈值弹窗输入并构造持久化覆写载荷（非法价格/涨跌幅/非数字一律拒绝） */
export function validateAndBuildWatchlistThresholdPayload(
  draft: ThresholdDraft
): WatchlistDraftValidationResult {
  const override: WatchlistThresholdOverride = {};

  if (draft.slopeWindow) {
    override.slopeWindow = Number(draft.slopeWindow) as SlopeWindowOption;
  }

  const parseSlopeNum = (raw: string): number | undefined | 'INVALID' => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : 'INVALID';
  };

  const surgeSlope = parseSlopeNum(draft.surgeSlopeThreshold);
  if (surgeSlope === 'INVALID') return { ok: false, error: '急放斜率阈值须为有效数字' };
  if (surgeSlope !== undefined) override.surgeSlopeThreshold = surgeSlope;

  const surgeMult = parseSlopeNum(draft.surgeMultipleThreshold);
  if (surgeMult === 'INVALID') return { ok: false, error: '急放区间倍数须为有效数字' };
  if (surgeMult !== undefined) override.surgeMultipleThreshold = surgeMult;

  const shrinkSlope = parseSlopeNum(draft.shrinkSlopeThreshold);
  if (shrinkSlope === 'INVALID') return { ok: false, error: '急缩斜率阈值须为有效数字' };
  if (shrinkSlope !== undefined) override.shrinkSlopeThreshold = shrinkSlope;

  const shrinkMult = parseSlopeNum(draft.shrinkMultipleThreshold);
  if (shrinkMult === 'INVALID') return { ok: false, error: '急缩区间倍数须为有效数字' };
  if (shrinkMult !== undefined) override.shrinkMultipleThreshold = shrinkMult;

  if (draft.matchMode) {
    override.matchMode = draft.matchMode;
  }

  const cooldown = parseSlopeNum(draft.cooldownMinutes);
  if (cooldown === 'INVALID') return { ok: false, error: '冷却时长须为有效数字' };
  if (cooldown !== undefined) override.cooldownMinutes = cooldown;

  // 价格与涨跌幅阈值提醒（价格保留最多 4 位小数兼容 ETF/LOF，严格拒绝 0 / 负数 / 非数字 / 越界）
  const pAbove = parseOptionalPriceInput(draft.priceAbove, '价格上破');
  if (!pAbove.ok) return { ok: false, error: pAbove.error! };
  if (pAbove.value !== undefined) override.priceAbove = pAbove.value;

  const pBelow = parseOptionalPriceInput(draft.priceBelow, '价格下破');
  if (!pBelow.ok) return { ok: false, error: pBelow.error! };
  if (pBelow.value !== undefined) override.priceBelow = pBelow.value;

  const pctAbove = parseOptionalChangePctAboveInput(draft.changePctAbove, '涨幅达到');
  if (!pctAbove.ok) return { ok: false, error: pctAbove.error! };
  if (pctAbove.value !== undefined) override.changePctAbove = pctAbove.value;

  const pctBelow = parseOptionalChangePctBelowInput(draft.changePctBelow, '跌幅达到');
  if (!pctBelow.ok) return { ok: false, error: pctBelow.error! };
  if (pctBelow.value !== undefined) override.changePctBelow = pctBelow.value;

  return {
    ok: true,
    payload: Object.keys(override).length > 0 ? override : null,
  };
}

export function WatchlistPanel({
  watchlistRows,
  market,
  globalConfig,
  onWatchlistChanged,
  onJumpToChart,
  onModalOpenChange,
}: WatchlistPanelProps) {
  const [keyword, setKeyword] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchedKeyword, setSearchedKeyword] = useState('');
  const [results, setResults] = useState<TickerSearchResult[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [draggingSymbol, setDraggingSymbol] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState<ThresholdDraft | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [savingModal, setSavingModal] = useState(false);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchReqIdRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [importUpdateExisting, setImportUpdateExisting] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<WatchlistImportResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const existingSymbols = new Set(watchlistRows.map((w) => w.symbol));
  const importParsed = useMemo(
    () => (importText.trim() ? parseWatchlistImportText(importText) : { entries: [], issues: [] }),
    [importText]
  );

  const openImportModal = () => {
    setImportResult(null);
    setImportError(null);
    setImportText('');
    setImportMode('merge');
    setImportUpdateExisting(true);
    setImportOpen(true);
  };

  const closeImportModal = () => {
    setImportOpen(false);
    setImportResult(null);
    setImportError(null);
    setImportText('');
  };

  // 同步模态框开关状态至主进程，并在弹窗打开时用 Esc 仅关闭弹窗而不隐藏整个详情窗口
  const modalOpen = editingDraft !== null || importOpen;
  useEffect(() => {
    onModalOpenChange?.(modalOpen);
    if (!modalOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (editingDraft !== null) {
          setEditingDraft(null);
        } else {
          setImportOpen(false);
          setImportResult(null);
          setImportError(null);
          setImportText('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [modalOpen, editingDraft, onModalOpenChange]);

  useEffect(() => {
    return () => {
      onModalOpenChange?.(false);
    };
  }, [onModalOpenChange]);

  useEffect(() => {
    const trimmed = keyword.trim();
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchReqIdRef.current += 1;
    const reqId = searchReqIdRef.current;

    if (!trimmed) {
      setResults([]);
      setSearchedKeyword('');
      setSearching(false);
      return;
    }

    searchTimerRef.current = setTimeout(() => {
      setSearching(true);
      setErrorMsg(null);
      void window.api
        .searchTickers(trimmed, 10)
        .then((list) => {
          if (reqId !== searchReqIdRef.current) return;
          setResults(list);
          setSearchedKeyword(trimmed);
        })
        .catch((err: unknown) => {
          if (reqId !== searchReqIdRef.current) return;
          setResults([]);
          setSearchedKeyword(trimmed);
          setErrorMsg(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (reqId !== searchReqIdRef.current) return;
          setSearching(false);
        });
    }, 280);

    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, [keyword]);

  const handleAdd = async (item: TickerSearchResult) => {
    setErrorMsg(null);
    try {
      const next = await window.api.addWatchlistItem({ symbol: item.symbol, name: item.name });
      onWatchlistChanged(next);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRemove = async (symbol: string) => {
    setErrorMsg(null);
    try {
      const next = await window.api.removeWatchlistItem(symbol);
      onWatchlistChanged(next);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const applyReorder = async (symbols: string[]): Promise<boolean> => {
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      const next = await window.api.reorderWatchlist(symbols);
      onWatchlistChanged(next);
      return true;
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  const handleMove = async (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= watchlistRows.length) return;
    const symbols = watchlistRows.map((w) => w.symbol);
    const [moved] = symbols.splice(index, 1);
    symbols.splice(targetIdx, 0, moved);
    await applyReorder(symbols);
  };

  const handleDropOn = async (targetSymbol: string) => {
    if (!draggingSymbol || draggingSymbol === targetSymbol) {
      setDraggingSymbol(null);
      return;
    }
    const symbols = watchlistRows.map((w) => w.symbol);
    const fromIdx = symbols.indexOf(draggingSymbol);
    const toIdx = symbols.indexOf(targetSymbol);
    if (fromIdx < 0 || toIdx < 0) {
      setDraggingSymbol(null);
      return;
    }
    const [moved] = symbols.splice(fromIdx, 1);
    symbols.splice(toIdx, 0, moved);
    setDraggingSymbol(null);
    await applyReorder(symbols);
  };

  const handleMoveToEdge = async (symbol: string, edge: 'top' | 'bottom') => {
    const symbols = watchlistRows.map((w) => w.symbol);
    const nextSymbols = moveSymbolToEdge(symbols, symbol, edge);
    if (nextSymbols.every((value, index) => value === symbols[index])) return;
    if (await applyReorder(nextSymbols)) {
      const row = watchlistRows.find((item) => item.symbol === symbol);
      const label = row?.name ?? symbol;
      setFeedbackMsg(edge === 'top' ? `已将 ${label} 置顶` : `已将 ${label} 置底`);
    }
  };

  const handleQuickSort = async (mode: WatchlistQuickSortMode) => {
    if (watchlistRows.length < 2) return;
    const metrics = new Map<string, WatchlistSortMetric>();
    for (const stock of market?.watchlist ?? []) {
      metrics.set(stock.symbol, {
        changePct: stock.quote?.changePct ?? null,
        turnover: stock.quote?.turnover ?? null,
      });
    }
    const symbols = sortWatchlistSymbols(watchlistRows, metrics, mode);
    if (symbols.every((value, index) => value === watchlistRows[index]?.symbol)) {
      setFeedbackMsg('当前已是该排序顺序');
      return;
    }
    if (await applyReorder(symbols)) {
      const labels: Record<WatchlistQuickSortMode, string> = {
        symbol: '代码升序',
        name: '名称升序',
        changePct: '涨幅降序',
        turnover: '成交额降序',
      };
      setFeedbackMsg(`已按${labels[mode]}重新排序`);
    }
  };

  const handleHighlightChange = async (symbol: string, color: WatchlistHighlightColor | null) => {
    setErrorMsg(null);
    try {
      const next = await window.api.updateWatchlistItem({ symbol, highlightColor: color });
      onWatchlistChanged(next);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      const result = await window.api.exportWatchlistFile();
      if (!result.canceled && result.filePath) {
        setFeedbackMsg(`已导出 ${result.count} 只自选股 → ${result.filePath}`);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const handleImportFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setImportError('文件过大（最大 2 MB）');
      return;
    }
    try {
      const text = await file.text();
      setImportText(text);
      setImportResult(null);
      setImportError(null);
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportSubmit = async () => {
    if (importing) return;
    const entries = importParsed.entries;
    if (entries.length === 0) {
      setImportError('没有可导入的有效条目，请检查输入内容');
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const result = await window.api.importWatchlist({
        entries,
        mode: importMode,
        updateExisting: importUpdateExisting,
      });
      onWatchlistChanged(result.list);
      setImportResult(result);
      setImportText('');
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleToggleAlert = async (symbol: string, alertEnabled: boolean) => {
    setErrorMsg(null);
    try {
      const next = await window.api.updateWatchlistItem({ symbol, alertEnabled });
      onWatchlistChanged(next);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const openThresholdModal = (row: WatchlistItemRow) => {
    const ov = parseOverride(row.customThresholdsJson);
    setModalError(null);
    setEditingDraft({
      symbol: row.symbol,
      name: row.name,
      slopeWindow: ov.slopeWindow ? (String(ov.slopeWindow) as '3' | '5' | '10') : '',
      surgeSlopeThreshold:
        ov.surgeSlopeThreshold !== undefined ? String(ov.surgeSlopeThreshold) : '',
      surgeMultipleThreshold:
        ov.surgeMultipleThreshold !== undefined ? String(ov.surgeMultipleThreshold) : '',
      shrinkSlopeThreshold:
        ov.shrinkSlopeThreshold !== undefined ? String(ov.shrinkSlopeThreshold) : '',
      shrinkMultipleThreshold:
        ov.shrinkMultipleThreshold !== undefined ? String(ov.shrinkMultipleThreshold) : '',
      matchMode: ov.matchMode ?? '',
      cooldownMinutes: ov.cooldownMinutes !== undefined ? String(ov.cooldownMinutes) : '',
      priceAbove: ov.priceAbove !== undefined ? String(ov.priceAbove) : '',
      priceBelow: ov.priceBelow !== undefined ? String(ov.priceBelow) : '',
      changePctAbove: ov.changePctAbove !== undefined ? String(ov.changePctAbove) : '',
      changePctBelow: ov.changePctBelow !== undefined ? String(ov.changePctBelow) : '',
    });
  };

  const saveThresholdModal = async () => {
    if (!editingDraft || savingModal) return;
    const validated = validateAndBuildWatchlistThresholdPayload(editingDraft);
    if (!validated.ok) {
      setModalError(validated.error);
      return;
    }

    setSavingModal(true);
    setModalError(null);
    setErrorMsg(null);
    try {
      const next = await window.api.updateWatchlistItem({
        symbol: editingDraft.symbol,
        customThresholds: validated.payload,
      });
      onWatchlistChanged(next);
      setEditingDraft(null);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingModal(false);
    }
  };

  const resetThresholdsToGlobal = async () => {
    if (!editingDraft || savingModal) return;
    setSavingModal(true);
    setModalError(null);
    setErrorMsg(null);
    try {
      const next = await window.api.updateWatchlistItem({
        symbol: editingDraft.symbol,
        customThresholds: null,
      });
      onWatchlistChanged(next);
      setEditingDraft(null);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingModal(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* 搜索添加区 */}
      <section className="panel-card">
        <h2 className="panel-title">
          <span>搜索并添加自选股 / 场内 ETF（同花顺优先，公开源兜底）</span>
          <span style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: 400 }}>
            支持 6 位代码或中文简称
          </span>
        </h2>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <input
            type="text"
            className="text-input"
            style={{ flex: 1 }}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="输入代码或名称，例如 600519、588170、宁德时代、科创半导体ETF…"
          />
          {keyword && (
            <button type="button" className="btn" onClick={() => setKeyword('')}>
              清空
            </button>
          )}
        </div>

        {errorMsg && (
          <div className="tone-warn" style={{ marginTop: '8px', fontSize: '12px' }}>
            ⚠ {errorMsg}
          </div>
        )}

        {searching && (
          <div style={{ marginTop: '8px', fontSize: '12px', color: 'var(--text-secondary)' }}>
            正在检索标的…
          </div>
        )}

        {!searching && !errorMsg && searchedKeyword === keyword.trim() && searchedKeyword && results.length === 0 && (
          <div style={{ marginTop: '8px', fontSize: '12px', color: 'var(--text-secondary)' }}>
            未找到匹配的沪深股票、场内 ETF/LOF 或指数
          </div>
        )}

        {!searching && results.length > 0 && (
          <div className="search-result-list">
            {results.map((item) => {
              const upperSym = item.symbol.toUpperCase();
              const added = existingSymbols.has(item.symbol);
              const isCoreIndex = CORE_INDEX_SYMBOL_SET.has(upperSym);
              const isOptionalIndex = OPTIONAL_INDEX_SYMBOL_SET.has(upperSym);
              return (
                <div key={item.symbol} className="search-result-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <strong>{item.name}</strong>
                    <span className="muted-mono">{item.symbol}</span>
                    {item.assetType === 'FUND' && <span className="scope-tag">场内基金</span>}
                    <span className="scope-tag">{formatSourceLabel(item.source)}</span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    disabled={added || isCoreIndex || isOptionalIndex}
                    onClick={() => void handleAdd(item)}
                  >
                    {isCoreIndex
                      ? '请在设置中配置'
                      : isOptionalIndex
                        ? '请在设置中开启'
                        : added
                          ? '已添加'
                          : '+ 加入自选'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 自选股管理表 */}
      <section className="panel-card">
        <h2 className="panel-title">
          <span>已监控自选股（共 {watchlistRows.length} 只 · 支持拖拽 / 按钮排序与行高亮）</span>
        </h2>

        <div className="watchlist-toolbar">
          <div className="watchlist-toolbar-group" role="group" aria-label="快速排序">
            <span className="watchlist-toolbar-label">快速排序</span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={watchlistRows.length < 2}
              title="按代码升序排列（会覆盖当前手动顺序）"
              onClick={() => void handleQuickSort('symbol')}
            >
              代码
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={watchlistRows.length < 2}
              title="按名称升序排列（会覆盖当前手动顺序）"
              onClick={() => void handleQuickSort('name')}
            >
              名称
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={watchlistRows.length < 2}
              title="按涨幅从高到低排列，无行情数据排在末尾"
              onClick={() => void handleQuickSort('changePct')}
            >
              涨幅↓
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={watchlistRows.length < 2}
              title="按成交额从高到低排列，无行情数据排在末尾"
              onClick={() => void handleQuickSort('turnover')}
            >
              成交额↓
            </button>
          </div>
          <div className="watchlist-toolbar-group">
            <button type="button" className="btn btn-sm btn-accent" onClick={openImportModal}>
              批量添加 / 导入
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={exporting}
              title="导出包含提醒开关、自定义阈值与高亮设置的 JSON 备份"
              onClick={() => void handleExport()}
            >
              {exporting ? '导出中…' : '导出 JSON'}
            </button>
          </div>
        </div>
        {feedbackMsg && (
          <div className="watchlist-feedback" role="status">
            {feedbackMsg}
          </div>
        )}

        {watchlistRows.length === 0 ? (
          <div style={{ color: 'var(--text-secondary)', fontSize: '12px', padding: '12px 0' }}>
            尚未添加自选股。添加后将在 HUD 中同步展示，并在下一轮轮询中自动补齐今/昨 1 分钟分时基线。
          </div>
        ) : (
          <div className="watchlist-manage-list">
            {watchlistRows.map((row, idx) => {
              const snap = market?.watchlist.find((w) => w.symbol === row.symbol) ?? null;
              const price = resolveSymbolPrice(snap);
              const pct = resolveSymbolChangePct(snap);
              const turnover = resolveSymbolTurnover(snap);
              const badge = formatVolumeState(snap?.metrics?.volumeState);
              const hasCustom = Boolean(row.customThresholdsJson);
              const toneClass = getSignedToneClass(pct);
              const highlightStyle = getWatchlistHighlightStyle(row.highlightColor);
              const highlighted = Boolean(highlightStyle);

              return (
                <div
                  key={row.symbol}
                  className={`watchlist-manage-row ${draggingSymbol === row.symbol ? 'dragging' : ''} ${highlighted ? 'watchlist-manage-row-highlighted' : ''}`}
                  style={highlightStyle}
                  draggable
                  onDragStart={() => setDraggingSymbol(row.symbol)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => void handleDropOn(row.symbol)}
                  onDragEnd={() => setDraggingSymbol(null)}
                >
                  <div className="wl-col-drag" title="按住拖拽排序">
                    ⋮⋮
                  </div>
                  <div
                    className="wl-col-name"
                    onClick={() => onJumpToChart(row.symbol)}
                    title="点击查看该股分时能量图"
                  >
                    <strong>
                      {highlighted && (
                        <span className="wl-highlight-star" aria-label="已高亮">
                          ★{' '}
                        </span>
                      )}
                      {row.name}
                    </strong>
                    <span className="muted-mono">{row.symbol}</span>
                  </div>
                  <div className="wl-col-quote">
                    <span>{formatPrice(price, row.symbol)}</span>
                    <span className={toneClass}>{formatSignedPct(pct, 2)}</span>
                    <span style={{ color: 'var(--text-secondary)' }}>
                      {turnover !== null ? formatTurnover(turnover) : '待拉取/降级'}
                    </span>
                    <span className={`badge badge-compact badge-${badge.tone}`}>{badge.label}</span>
                  </div>
                  <div className="wl-col-actions">
                    <select
                      className="text-input wl-highlight-select"
                      aria-label={`${row.name} 高亮设置`}
                      title="高亮设置：选中颜色后在自选股管理、HUD 与详情页突出显示"
                      value={row.highlightColor ?? ''}
                      onChange={(e) =>
                        void handleHighlightChange(
                          row.symbol,
                          e.target.value ? (e.target.value as WatchlistHighlightColor) : null
                        )
                      }
                    >
                      <option value="">不高亮</option>
                      {WATCHLIST_HIGHLIGHT_COLORS.map((color) => (
                        <option key={color} value={color}>
                          ★ {WATCHLIST_HIGHLIGHT_META[color].label}
                        </option>
                      ))}
                    </select>
                    <label className="inline-check" title="单股急放/急缩与价格/涨跌幅提醒开关">
                      <input
                        type="checkbox"
                        checked={row.alertEnabled}
                        onChange={(e) => void handleToggleAlert(row.symbol, e.target.checked)}
                      />
                      <span>提醒</span>
                    </label>
                    <button
                      type="button"
                      className={`btn btn-sm ${hasCustom ? 'btn-accent' : ''}`}
                      onClick={() => openThresholdModal(row)}
                    >
                      {hasCustom ? '已自定义阈值' : '阈值'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === 0}
                      title="上移"
                      onClick={() => void handleMove(idx, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === watchlistRows.length - 1}
                      title="下移"
                      onClick={() => void handleMove(idx, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === 0}
                      title="移到首位"
                      onClick={() => void handleMoveToEdge(row.symbol, 'top')}
                    >
                      置顶
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === watchlistRows.length - 1}
                      title="移到末位"
                      onClick={() => void handleMoveToEdge(row.symbol, 'bottom')}
                    >
                      置底
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => void handleRemove(row.symbol)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 批量添加 / 导入自选股弹窗 */}
      {importOpen && (
        <div className="modal-backdrop" onClick={closeImportModal}>
          <div
            className="modal-card"
            role="dialog"
            aria-label="批量添加或导入自选股"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="panel-title">
              <span>批量添加 / 导入自选股</span>
              <button type="button" className="icon-btn" onClick={closeImportModal}>
                ×
              </button>
            </h3>

            {importResult ? (
              <div className="wl-import-result">
                <div className="wl-import-result-summary">
                  导入完成：新增 <strong>{importResult.added}</strong> 只 · 更新{' '}
                  <strong>{importResult.updated}</strong> 只 · 跳过{' '}
                  <strong>{importResult.skipped}</strong> 只 · 提示{' '}
                  <strong>{importResult.issues.length}</strong> 条
                </div>
                {importResult.issues.length > 0 && (
                  <ul className="wl-import-issue-list">
                    {importResult.issues.slice(0, 30).map((issue, index) => (
                      <li key={`${issue.symbol ?? 'issue'}-${index}`}>
                        {issue.line !== undefined ? `第 ${issue.line} 行 ` : ''}
                        {issue.symbol ? `${issue.symbol}：` : ''}
                        {issue.reason}
                      </li>
                    ))}
                    {importResult.issues.length > 30 && (
                      <li>… 其余 {importResult.issues.length - 30} 条提示已省略</li>
                    )}
                  </ul>
                )}
                <div className="modal-footer">
                  <button type="button" className="btn btn-accent" onClick={closeImportModal}>
                    完成
                  </button>
                </div>
              </div>
            ) : (
              <>
                {importError && (
                  <div className="modal-error-banner" role="alert" style={{ marginBottom: '10px' }}>
                    ⚠ {importError}
                  </div>
                )}
                <div className="modal-section-title">粘贴标的列表或导出的 JSON 备份</div>
                <textarea
                  className="text-input wl-import-textarea"
                  rows={7}
                  aria-label="自选股导入内容"
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value);
                    setImportResult(null);
                    setImportError(null);
                  }}
                  placeholder={
                    '每行一个标的，例如：\n600519\n300750.SZ 宁德时代\n588170.SH,科创半导体ETF\n也可直接粘贴「导出 JSON」内容'
                  }
                />
                <div className="wl-import-file-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    选择文件（JSON / TXT / CSV）
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,.txt,.csv,application/json,text/plain,text/csv"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleImportFileChange(e)}
                  />
                  <span className="wl-import-hint">
                    纯文本支持 6 位代码（自动推断沪深）、代码+名称；单次最多 500 条
                  </span>
                </div>

                {importText.trim() && (
                  <div className="wl-import-preview">
                    <div className="wl-import-preview-summary">
                      已识别有效标的 <strong>{importParsed.entries.length}</strong> 条
                      {importParsed.issues.length > 0
                        ? ` · 提示 ${importParsed.issues.length} 条`
                        : ''}
                    </div>
                    {importParsed.entries.length > 0 && (
                      <div className="wl-import-preview-chips">
                        {importParsed.entries.slice(0, 24).map((entry) => (
                          <span key={entry.symbol} className="scope-tag">
                            {entry.symbol}
                            {entry.name ? ` ${entry.name}` : ''}
                          </span>
                        ))}
                        {importParsed.entries.length > 24 && (
                          <span className="scope-tag">… 共 {importParsed.entries.length} 条</span>
                        )}
                      </div>
                    )}
                    {importParsed.issues.length > 0 && (
                      <ul className="wl-import-issue-list">
                        {importParsed.issues.slice(0, 8).map((issue, index) => (
                          <li key={`${issue.line ?? 'x'}-${index}`}>
                            {issue.line !== undefined ? `第 ${issue.line} 行 ` : ''}
                            {issue.symbol ? `${issue.symbol}：` : ''}
                            {issue.reason}
                          </li>
                        ))}
                        {importParsed.issues.length > 8 && (
                          <li>… 其余 {importParsed.issues.length - 8} 条提示已省略</li>
                        )}
                      </ul>
                    )}
                  </div>
                )}

                <div className="wl-import-options">
                  <label className="inline-check">
                    <input
                      type="checkbox"
                      checked={importMode === 'replace'}
                      onChange={(e) => setImportMode(e.target.checked ? 'replace' : 'merge')}
                    />
                    <span>导入前清空现有自选股（完整还原备份；无有效条目时不会清空）</span>
                  </label>
                  {importMode === 'merge' && (
                    <label className="inline-check">
                      <input
                        type="checkbox"
                        checked={importUpdateExisting}
                        onChange={(e) => setImportUpdateExisting(e.target.checked)}
                      />
                      <span>更新已存在标的的名称、提醒开关、阈值与高亮设置</span>
                    </label>
                  )}
                </div>

                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn"
                    disabled={importing}
                    onClick={closeImportModal}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-accent"
                    disabled={importing || importParsed.entries.length === 0}
                    onClick={() => void handleImportSubmit()}
                  >
                    {importing ? '导入中…' : `确认导入 (${importParsed.entries.length})`}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* 单股自定义阈值弹窗 */}
      {editingDraft && (
        <div className="modal-backdrop" onClick={() => setEditingDraft(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3 className="panel-title">
              <span>
                单股提醒阈值配置 · {editingDraft.name} ({editingDraft.symbol})
              </span>
              <button type="button" className="icon-btn" onClick={() => setEditingDraft(null)}>
                ×
              </button>
            </h3>
            {modalError && (
              <div className="modal-error-banner" role="alert" style={{ marginBottom: '10px' }}>
                ⚠ {modalError}
              </div>
            )}

            <div className="modal-section-title">价格与涨跌幅提醒（留空不启用，当日每条规则最多触发一次）</div>
            <div className="modal-form-grid" style={{ marginBottom: '12px' }}>
              <label className="form-field">
                <span>价格上破（最多 4 位小数）</span>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="价格上破"
                  className="text-input"
                  placeholder="留空不启用（ETF 支持 3 位如 3.856）"
                  value={editingDraft.priceAbove}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({ ...editingDraft, priceAbove: e.target.value });
                  }}
                />
              </label>

              <label className="form-field">
                <span>价格下破（最多 4 位小数）</span>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="价格下破"
                  className="text-input"
                  placeholder="留空不启用（如 1480 或 0.622）"
                  value={editingDraft.priceBelow}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({ ...editingDraft, priceBelow: e.target.value });
                  }}
                />
              </label>

              <label className="form-field">
                <span>涨幅达到 (+X%)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="涨幅达到"
                  className="text-input"
                  placeholder="正数，如 3.5（留空不启用）"
                  value={editingDraft.changePctAbove}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({ ...editingDraft, changePctAbove: e.target.value });
                  }}
                />
              </label>

              <label className="form-field">
                <span>跌幅达到 (-Y%)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="跌幅达到"
                  className="text-input"
                  placeholder="负数，如 -3.5（留空不启用）"
                  value={editingDraft.changePctBelow}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({ ...editingDraft, changePctBelow: e.target.value });
                  }}
                />
              </label>
            </div>

            <div className="modal-section-title">急放 / 急缩量能参数覆写</div>
            <div className="setting-desc" style={{ marginBottom: '10px' }}>
              留空表示沿用全局默认设置（当前全局：窗口 {globalConfig?.slopeWindow ?? 5} 分钟，急放{' '}
              +{globalConfig?.surgeSlopeThreshold ?? 3.0}%/分 & {globalConfig?.surgeMultipleThreshold ?? 1.5}x，急缩{' '}
              {globalConfig?.shrinkSlopeThreshold ?? -3.0}%/分 & {globalConfig?.shrinkMultipleThreshold ?? 0.65}x，模式{' '}
              {globalConfig?.matchMode ?? 'AND'}）。
            </div>

            <div className="modal-form-grid">
              <label className="form-field">
                <span>斜率窗口（分钟）</span>
                <select
                  className="text-input"
                  value={editingDraft.slopeWindow}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({
                      ...editingDraft,
                      slopeWindow: e.target.value as '' | '3' | '5' | '10',
                    });
                  }}
                >
                  <option value="">跟随全局 ({globalConfig?.slopeWindow ?? 5}m)</option>
                  <option value="3">3 分钟</option>
                  <option value="5">5 分钟</option>
                  <option value="10">10 分钟</option>
                </select>
              </label>

              <label className="form-field">
                <span>触发组合模式</span>
                <select
                  className="text-input"
                  value={editingDraft.matchMode}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({
                      ...editingDraft,
                      matchMode: e.target.value as '' | AlertMatchModeType,
                    });
                  }}
                >
                  <option value="">跟随全局 ({globalConfig?.matchMode ?? 'AND'})</option>
                  <option value="AND">且 (AND) — 双指标同时满足</option>
                  <option value="OR">或 (OR) — 任一指标满足</option>
                </select>
              </label>

              <label className="form-field">
                <span>急放斜率阈值 (%/分)</span>
                <input
                  type="number"
                  step="0.1"
                  className="text-input"
                  placeholder={String(
                    globalConfig?.surgeSlopeThreshold ?? DEFAULT_ALERT_CONFIG.surgeSlopeThreshold
                  )}
                  value={editingDraft.surgeSlopeThreshold}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({ ...editingDraft, surgeSlopeThreshold: e.target.value });
                  }}
                />
              </label>

              <label className="form-field">
                <span>急放区间倍数 (x)</span>
                <input
                  type="number"
                  step="0.05"
                  className="text-input"
                  placeholder={String(globalConfig?.surgeMultipleThreshold ?? 1.5)}
                  value={editingDraft.surgeMultipleThreshold}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({ ...editingDraft, surgeMultipleThreshold: e.target.value });
                  }}
                />
              </label>

              <label className="form-field">
                <span>急缩斜率阈值 (%/分)</span>
                <input
                  type="number"
                  step="0.1"
                  className="text-input"
                  placeholder={String(
                    globalConfig?.shrinkSlopeThreshold ?? DEFAULT_ALERT_CONFIG.shrinkSlopeThreshold
                  )}
                  value={editingDraft.shrinkSlopeThreshold}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({ ...editingDraft, shrinkSlopeThreshold: e.target.value });
                  }}
                />
              </label>

              <label className="form-field">
                <span>急缩区间倍数 (x)</span>
                <input
                  type="number"
                  step="0.05"
                  className="text-input"
                  placeholder={String(globalConfig?.shrinkMultipleThreshold ?? 0.65)}
                  value={editingDraft.shrinkMultipleThreshold}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({ ...editingDraft, shrinkMultipleThreshold: e.target.value });
                  }}
                />
              </label>

              <label className="form-field">
                <span>冷却时长（分钟）</span>
                <input
                  type="number"
                  step="1"
                  min={1}
                  max={120}
                  className="text-input"
                  placeholder={String(globalConfig?.cooldownMinutes ?? 5)}
                  value={editingDraft.cooldownMinutes}
                  onChange={(e) => {
                    setModalError(null);
                    setEditingDraft({ ...editingDraft, cooldownMinutes: e.target.value });
                  }}
                />
              </label>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                disabled={savingModal}
                title="清空全部单股价格/涨跌幅阈值并将急缩放参数恢复为跟随全局默认"
                onClick={() => void resetThresholdsToGlobal()}
              >
                清空全部单股配置
              </button>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className="btn"
                  disabled={savingModal}
                  onClick={() => setEditingDraft(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-accent"
                  disabled={savingModal}
                  onClick={() => void saveThresholdModal()}
                >
                  {savingModal ? '保存中…' : '保存覆写'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
