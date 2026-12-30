// Personal Finance Tracker - application entry point. Generated from spec by termux-code templates;
// edit the spec or the domain module, not this file by hand.

import { Store } from './store.mjs';
import { JsonFileStore } from './persistence.mjs';
import { runCommand, formatResult, UsageError } from './cli.mjs';
import { listen } from './router.mjs';

export function createContext({ dbPath = null, store = new Store() } = {}) {
  const fileStore = dbPath ? new JsonFileStore(dbPath) : null;
  let loadInfo = null;
  if (fileStore) loadInfo = fileStore.loadInto(store);
  const autosave = fileStore ? fileStore.attachAutosave(store) : null;
  const ctx = {
    store,
    fileStore,
    loadInfo,
    persist() {
      if (autosave) return autosave.flush();
      return { saved: false };
    },
    exportJson() {
      const exporter = fileStore || new JsonFileStore('export.json');
      return exporter.exportJson(store);
    },
    close() {
      if (autosave) return autosave.stop();
      return { saved: false };
    },
  };
  return ctx;
}
export async function main(argv = process.argv.slice(2)) {
  const dbFlag = argv.indexOf('--db');
  const dbPath = dbFlag !== -1 ? argv[dbFlag + 1] : (process.env.FINANCE_TRACKER_DB || 'finance-tracker.json');
  const json = argv.includes('--json');
  const cleaned = argv.filter((arg, i) => arg !== '--json' && !(dbFlag !== -1 && (i === dbFlag || i === dbFlag + 1)));
  const ctx = createContext({ dbPath });
  if (ctx.loadInfo?.warning) console.error('warning: ' + ctx.loadInfo.warning);
  try {
    if (cleaned[0] === 'serve') {
      const portFlag = cleaned.indexOf('--port');
      const port = portFlag !== -1 ? Number(cleaned[portFlag + 1]) : 3000;
      const { url } = await listen(ctx, port);
      console.log('Personal Finance Tracker listening at ' + url + ' (db: ' + dbPath + ')');
      return { serving: true, url };
    }
    const result = runCommand(ctx, cleaned);
    console.log(formatResult(result, { json }));
    ctx.close();
    return result;
  } catch (error) {
    ctx.close();
    if (error instanceof UsageError || error.status) {
      console.error('error: ' + error.message);
      if (Array.isArray(error.errors)) for (const line of error.errors) console.error('  - ' + line);
      process.exitCode = error.status === 404 ? 3 : 2;
      return { error: error.message };
    }
    throw error;
  }
}
const invokedDirectly = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (invokedDirectly) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
