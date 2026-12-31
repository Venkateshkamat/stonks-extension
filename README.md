# Stonks Watch

[![VS Marketplace downloads](https://vsmarketplacebadges.dev/downloads-short/venkateshkamat.stonks-watch.svg?label=VS%20Marketplace%20downloads)](https://marketplace.visualstudio.com/items?itemName=venkateshkamat.stonks-watch)
[![Open VSX downloads](https://img.shields.io/open-vsx/dt/venkateshkamat/stonks-watch?label=Open%20VSX%20downloads&color=a60ee5)](https://open-vsx.org/extension/venkateshkamat/stonks-watch)
[![Release](https://img.shields.io/github/v/release/Venkateshkamat/stonks-extension?label=release)](https://github.com/Venkateshkamat/stonks-extension/releases/latest)
[![License: MIT](https://img.shields.io/github/license/Venkateshkamat/stonks-extension)](LICENSE)

> Your Indian, US and crypto portfolio in the status bar of VS Code and Cursor, one click from a full panel.

![The portfolio panel in its blueprint design: the Import button in the top bar, totals, the 30-day portfolio value, key figures, an allocation donut, daily profit columns, holdings with their broker and account, and index levels](media/screenshot-stocks.png)

## Features

- **Status bar:** your profit/loss for today, 15 days, 30 days or in total, plus any holding, index or coin you pin.
- **Panel:** Stocks, Crypto and Heatmap views, 1D / 15D / 30D charts, and totals in INR or USD.
- **Visuals:** press **Add visual** to add, remove or reorder 11 of them.
- **Markets:** NSE, BSE, US stocks and crypto, with US pre-market and after-hours prices at the press of a button.
- **Import:** holdings from your broker's CSV or Excel file, reviewed before anything is saved.
- **Hide amounts:** shows percentages only, handy for screen sharing.
- **Light:** closed markets are not refreshed, and only the visuals on your panel are fetched and computed.

## Getting started

Run **Stonks: Add Holding** from the command palette and enter the symbol (`RELIANCE`, `AAPL`, `BTC`), quantity and buy price (the buy date is optional). Click the status bar to open the panel. All other commands are under **Stonks** too.

Prices come from Yahoo Finance. For US stocks and crypto you can add a free [Finnhub](https://finnhub.io/register) key with **Stonks: Set Finnhub API Key**.

## Import from your broker

Press **Import** in the panel or run **Stonks: Import Holdings**, choose a CSV or Excel (`.xlsx`) file and check the rows. Nothing is saved until you confirm, and the message afterwards offers **Undo**, which works until your holdings change.

- **US brokers:** Fidelity, Schwab, Robinhood, E*TRADE, Merrill, J.P. Morgan / Chase, Interactive Brokers, M1 Finance, tastytrade, Coinbase. **India:** Zerodha, Groww, Angel One, ICICI Direct, Fyers.
- With these, several purchases of a stock in one account become one holding at the average price. Robinhood and Coinbase holdings are worked out from your history, so export it from the day you opened the account.
- **Other holdings files** need a symbol or ISIN, a quantity and a purchase price or total cost. You match the columns.
- **What you already have:** replace, delete all, or keep everything and add. "Replace" removes everything from this broker's earlier imports, also accounts that are not in this file and changes you made by hand; the screen names what will be gone. Holdings you typed in yourself stay, so a stock that is also in the file is then there twice.
- **Not read:** old `.xls` or password-protected files, PDFs, other brokers' trade histories, files without a purchase price (as from Vanguard, Upstox and Dhan's demat statement), over 10 MB or with more than 500 holdings.
- **Not imported:** cash, the common stablecoins (USDC, USDT, DAI, PYUSD, GUSD), options, bonds, short positions, mutual funds from Indian brokers, stocks and coins transferred in without a price (from Robinhood and Coinbase the whole holding, even if only part of it was transferred), and anything that is not an NSE or BSE listing in rupees, or a US stock or coin priced in US dollars.

## Visuals

- **On by default:** key figures, allocation donut, daily profit columns.
- **Optional:** market pie, profit and loss bars, profit pie, holdings map, mix over time, day by day calendar, weekday pattern, row sparklines.

In the daily figures, a holding without a buy date counts as owned for the whole period, and all days use the current USDINR rate.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `stonks.baseCurrency` | `INR` | Currency for totals: `INR` or `USD`. |
| `stonks.refreshIntervalSeconds` | `60` | Seconds between refreshes (minimum 15). |
| `stonks.statusBarDuration` | `Total` | Change in the status bar: `1D`, `15D`, `30D` or `Total`. |
| `stonks.hideAmounts` | `false` | Show percentages only. |
| `stonks.extendedHours` | `false` | Fetch US pre-market and after-hours prices automatically while the panel is open. |

## Privacy and limitations

- Holdings are stored in your editor, and in Settings Sync if you use it. Only ticker symbols are sent, to Yahoo Finance and Finnhub. When you import a file that has ISINs, those are sent too, to Yahoo Finance only. The Finnhub key is kept in the editor's secret storage. No telemetry.
- An imported file is read by the extension and is not sent anywhere. An imported holding keeps the broker's name and the account's name, with at most the last four digits of its number, and these go into Settings Sync with it, if you use it.
- Heatmaps are TradingView widgets and load only while that view is open.
- Yahoo Finance is an unofficial API and data can be delayed. Exchange holidays are not modelled. Not financial advice.

## Development

```sh
npm ci
npm test                          # unit tests
npm run test:integration          # VS Code (macOS)
npm run test:integration:cursor   # Cursor (macOS)
npm run vsix
```

### Releasing

Bump `version` in `package.json`, add a `CHANGELOG.md` entry, run all tests locally and push to `main`. A GitHub release tagged `vX.Y.Z` (it must match `version`) then publishes to the VS Code Marketplace and Open VSX (secrets `VSCE_PAT` and `OVSX_PAT`). Pre-releases publish nothing. If a store fails, re-run Actions → Publish with the tag.

## License

[MIT](LICENSE)
