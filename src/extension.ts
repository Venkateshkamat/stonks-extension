import * as vscode from 'vscode';
import { MarketDataService } from './market/marketData';
import { FileQuoteCacheStorage, SharedQuoteCache } from './market/quoteCache';
import { PortfolioController } from './portfolio/controller';
import { PINS_KEY, PinStore } from './portfolio/pins';
import { HOLDINGS_KEY, HoldingsStore } from './portfolio/store';
import { FinnhubKeyManager } from './ui/apiKey';
import { registerCommands } from './ui/commands';
import { importDialogs } from './ui/importDialogs';
import { PanelPrefs } from './panel/prefs';
import { PortfolioPanel } from './ui/portfolioPanel';
import { StatusBarController } from './ui/statusBar';
import { VsCodeSettings } from './ui/vscodeSettings';
import { WindowFocus } from './ui/windowFocus';
import { StonksTestApi } from './testApi';

export async function activate(context: vscode.ExtensionContext): Promise<StonksTestApi | undefined> {
  context.globalState.setKeysForSync([HOLDINGS_KEY, PINS_KEY]);

  // The key manager needs the market service (to verify keys) and the service needs the key: break the cycle lazily.
  let keys: FinnhubKeyManager | undefined;
  const market = new MarketDataService({
    fetch: (url, init) => fetch(url, init),
    getFinnhubKey: () => keys?.get(),
  });
  keys = new FinnhubKeyManager(context.secrets, context.globalState, market);
  // SecretStorage is an IPC round trip: read the key in the background so the status bar can render first.
  const keysReady = keys.init().catch(() => undefined);

  const store = new HoldingsStore(context.globalState);
  const pins = new PinStore(context.globalState);
  const focus = new WindowFocus();
  // Quotes are shared with the other windows and survive restarts, so the status bar shows the last known numbers at once.
  const cache = new SharedQuoteCache(new FileQuoteCacheStorage(context.globalStorageUri.fsPath));
  const controller = new PortfolioController({ store, market, settings: new VsCodeSettings(), pins, focus, cache });
  const statusBar = new StatusBarController(controller);
  const dialogs = importDialogs();
  const panel = new PortfolioPanel(context.extensionUri, controller, new PanelPrefs(context.globalState), {
    store,
    lookups: { quote: (ref) => market.checkQuote(ref), findIsin: (isin) => market.findIsin(isin) },
    dialogs,
  });

  context.subscriptions.push(
    keys,
    focus,
    controller,
    statusBar,
    panel,
    keys.onDidChange(() => {
      market.clearAll();
      void controller.refresh('key');
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('stonks')) controller.notifySettingsChanged();
    }),
    ...registerCommands({
      store,
      market,
      controller,
      pins,
      keys,
      openPortfolio: () => panel.show(),
      importHoldings: () => panel.startImport(),
    }),
  );

  void keysReady.then(() => {
    void controller.start();
    void keys?.promptOnActivation();
  });

  // Integration-test hook: only exposed when the test launcher sets this env var; undefined for real users.
  return process.env.STONKS_INTEGRATION_TEST === '1' ? { store, pins, controller, statusBar, panel, dialogs, cacheDir: context.globalStorageUri.fsPath } : undefined;
}

export function deactivate(): void {
  // disposables are cleaned up via context.subscriptions
}
