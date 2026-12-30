import fs from 'node:fs';
import path from 'node:path';
import { app, dialog } from 'electron';
import { IPC_CHANNELS } from '../../shared/ipc';
import {
  MAX_WATCHLIST_IMPORT_ENTRIES,
  buildWatchlistExportFileName,
  normalizeWatchlistSymbol,
  serializeWatchlistExport,
} from '../../shared/watchlistTransfer';
import type {
  WatchlistAddInput,
  WatchlistExportFileResult,
  WatchlistImportEntry,
  WatchlistImportRequest,
  WatchlistImportResult,
  WatchlistUpdateInput,
} from '../../shared/types';
import type { MainIpcContext } from './types';

const IMPORT_NAME_RESOLVE_CONCURRENCY = 3;

/** 注册自选股增删改排、批量导入与导出 IPC */
export function registerWatchlistIpcHandlers(ctx: MainIpcContext): void {
  const { ipcMain, runtime } = ctx;

  const requireService = () => {
    if (!runtime.watchlistService) {
      throw new Error('WatchlistService is not initialized.');
    }
    return runtime.watchlistService;
  };

  const notifyWatchlistMutation = () => {
    runtime.interactiveReplayController?.syncWatchlistChanged();
    void runtime.scheduler?.refreshNow().catch(() => {});
  };

  /** 为缺少名称的导入条目并发解析中文简称（失败则保留代码，由服务端回退为代码名） */
  const resolveMissingNames = async (
    entries: readonly WatchlistImportEntry[]
  ): Promise<WatchlistImportEntry[]> => {
    const scheduler = runtime.scheduler;
    if (!scheduler) return entries.map((entry) => ({ ...entry }));

    const next = entries.map((entry) => ({ ...entry }));
    const pendingIndexes: number[] = [];
    next.forEach((entry, index) => {
      if (!entry.name || !entry.name.trim()) pendingIndexes.push(index);
    });
    if (pendingIndexes.length === 0) return next;

    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(IMPORT_NAME_RESOLVE_CONCURRENCY, pendingIndexes.length) },
      async () => {
        while (cursor < pendingIndexes.length) {
          const idx = pendingIndexes[cursor];
          cursor += 1;
          const entry = next[idx];
          let symbol: string;
          try {
            symbol = normalizeWatchlistSymbol(entry.symbol);
          } catch {
            continue;
          }
          try {
            const results = await scheduler.searchTickers(symbol.slice(0, 6), 5);
            const matched =
              results.find((item) => item.symbol.toUpperCase() === symbol) ?? results[0];
            if (matched?.name && matched.name.trim()) {
              entry.name = matched.name.trim().slice(0, 60);
            }
          } catch {
            // 名称解析失败不阻塞导入，服务端将使用 6 位代码作为名称
          }
        }
      }
    );
    await Promise.all(workers);
    return next;
  };

  ipcMain.handle(IPC_CHANNELS.WATCHLIST_GET_ALL, () => {
    if (!runtime.watchlistService) return [];
    return runtime.watchlistService.list();
  });

  ipcMain.handle(IPC_CHANNELS.WATCHLIST_ADD, (_event, input: WatchlistAddInput) => {
    const list = requireService().add(input);
    notifyWatchlistMutation();
    return list;
  });

  ipcMain.handle(IPC_CHANNELS.WATCHLIST_REMOVE, (_event, symbol: string) => {
    const list = requireService().remove(symbol);
    notifyWatchlistMutation();
    return list;
  });

  ipcMain.handle(IPC_CHANNELS.WATCHLIST_REORDER, (_event, symbols: string[]) => {
    const list = requireService().reorder(symbols);
    notifyWatchlistMutation();
    return list;
  });

  ipcMain.handle(IPC_CHANNELS.WATCHLIST_UPDATE, (_event, input: WatchlistUpdateInput) => {
    const list = requireService().update(input);
    notifyWatchlistMutation();
    return list;
  });

  ipcMain.handle(
    IPC_CHANNELS.WATCHLIST_IMPORT,
    async (_event, request: WatchlistImportRequest): Promise<WatchlistImportResult> => {
      const service = requireService();
      if (!request || typeof request !== 'object' || !Array.isArray(request.entries)) {
        throw new Error('无效的自选股导入请求');
      }
      if (request.entries.length > MAX_WATCHLIST_IMPORT_ENTRIES) {
        throw new Error(`单次最多导入 ${MAX_WATCHLIST_IMPORT_ENTRIES} 条自选股`);
      }
      const entries = await resolveMissingNames(request.entries);
      const result = service.importEntries({ ...request, entries });
      if (result.added > 0 || result.updated > 0) {
        notifyWatchlistMutation();
      }
      return result;
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.WATCHLIST_EXPORT_FILE,
    async (): Promise<WatchlistExportFileResult> => {
      const rows = requireService().list();
      const fileName = buildWatchlistExportFileName();
      let defaultPath = fileName;
      try {
        defaultPath = path.join(app.getPath('documents'), fileName);
      } catch {
        // 测试或非标准环境下无法获取文档目录时退回当前工作目录文件名
      }
      const result = await dialog.showSaveDialog({
        title: '导出自选股',
        defaultPath,
        filters: [{ name: '自选股备份 (*.json)', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) {
        return { canceled: true, filePath: null, count: 0 };
      }
      fs.writeFileSync(result.filePath, serializeWatchlistExport(rows), 'utf8');
      return { canceled: false, filePath: result.filePath, count: rows.length };
    }
  );
}
