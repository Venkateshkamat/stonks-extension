# Stonks Watch

[![VS Marketplace downloads](https://vsmarketplacebadges.dev/downloads-short/venkateshkamat.stonks-watch.svg?label=VS%20Marketplace%20downloads)](https://marketplace.visualstudio.com/items?itemName=venkateshkamat.stonks-watch)
[![Open VSX downloads](https://img.shields.io/open-vsx/dt/venkateshkamat/stonks-watch?label=Open%20VSX%20downloads&color=a60ee5)](https://open-vsx.org/extension/venkateshkamat/stonks-watch)
[![Release](https://img.shields.io/github/v/release/Venkateshkamat/stonks-extension?label=release)](https://github.com/Venkateshkamat/stonks-extension/releases/latest)
[![License: MIT](https://img.shields.io/github/license/Venkateshkamat/stonks-extension)](LICENSE)

> Your Indian, US and crypto portfolio in the status bar, one click from a full panel.

![The portfolio panel in its blueprint design: totals, the 30-day portfolio value, key figures, an allocation donut, daily profit columns, holdings and index levels](media/screenshot-stocks.png)

## What it does

- Shows your profit/loss in the status bar: `Stocks +4.21% | Crypto -1.30%`. Choose today's, 15-day, 30-day or total change.
- Pin any holding, index or coin next to it: `AAPL $231.40 +0.67%`.
- Click it for the panel: **Stocks**, **Crypto** and **Heatmap** views, 1D / 15D / 30D charts, INR / USD totals.
- Add the visuals you want to the panel: pies, profit and loss bars, a holdings map, key figures and more (see [Visuals](#visuals)).
- A blueprint design that looks the same in every light, dark and high-contrast editor theme.
- Supports NSE, BSE, US stocks and crypto. Type the bare symbol (`RELIANCE`, `AAPL`, `BTC`).
- US pre-market and after-hours prices in the panel, on demand or automatically (see `stonks.extendedHours`).
- **Hide amounts** shows percentages only, handy for screen sharing.
- Light on CPU and network: closed markets are not refreshed, unfocused windows refresh less, and windows share one cache.
- Works in VS Code and Cursor.

![The Heatmap view showing the S&P 500](media/screenshot-heatmap.png)

## Getting started

Run **Stonks: Add Holding** from the command palette, pick a market, and enter the symbol, quantity and buy price (buy date is optional). Optionally add a free [Finnhub](https://finnhub.io/register) key with **Stonks: Set Finnhub API Key**; without one, Yahoo Finance is used.

All commands are under **Stonks** in the command palette: add, edit or remove holdings, pin or unpin tickers, set base currency, set refresh interval, set the status bar P/L duration, toggle hide amounts, refresh, and set or clear the Finnhub key.

## Visuals

The panel starts with the 30-day portfolio value, key figures, the allocation donut and daily profit columns. Press **Add visual** to add, remove or reorder visuals; the portfolio value chart always stays first. Your choice is saved on your computer and used in both the Stocks and Crypto views.

![The Add visuals list open beside the panel](media/screenshot-visuals.png)

| Visual | On by default | Shows | Price history it needs |
| --- | --- | --- | --- |
| Key figures | Yes | Best and worst day, days up, deepest dip, largest holding, holdings in profit | One month |
| Allocation donut | Yes | Share of your money in each holding | None |
| Daily profit columns | Yes | What you gained or lost each day | One month |
| Market pie | No | Split across NSE, BSE and US, or your coins | None |
| Profit and loss bars | No | Which holdings made or lost you money | None |
| Profit pie | No | Which holdings your gains came from | None |
| Holdings map | No | Size is value, colour is the change today | None |
| Mix over time | No | What your total was made of each day | One month |
| Day by day | No | Good and bad days over three months | Three months |
| Weekday pattern | No | Your average change on each day of the week | Three months |
| Row sparklines | No | A 30-day line in every holdings row | One month |

Only the visuals you have added are fetched and computed, and only while the panel is visible. Those that need price history normally make one Yahoo request per holding, reused for an hour. A month of prices is shared with the 15D and 30D chart and status bar figures; the three months for the day by day calendar and the weekday pattern are a request of their own. A request that fails is tried again while the panel is visible, after 5 minutes at first and later once an hour, or at once when you press Refresh. With no visuals added there are no extra requests.

How the daily figures are worked out:

- A holding without a buy date counts as owned for the whole period. Add the buy date to leave out the days before it.
- On the buy date, the change is that day's close against your buy price. If the price is an average over several purchases, that day can look unusually good or bad.
- All days are converted at the current USDINR rate, so currency gains and losses are not included.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `stonks.baseCurrency` | `INR` | Currency for portfolio totals: `INR` or `USD`. |
| `stonks.refreshIntervalSeconds` | `60` | Seconds between refreshes (minimum 15). |
| `stonks.statusBarDuration` | `Total` | Change shown in the status bar: `1D`, `15D`, `30D` or `Total`. |
| `stonks.hideAmounts` | `false` | Show percentages only. |
| `stonks.extendedHours` | `false` | Fetch US pre-market and after-hours prices automatically while the panel is open (one extra Yahoo request per US holding per refresh). When off, the panel's **Pre/after-market** button fetches them on demand. |

## Data and privacy

- Quotes, charts and indices come from Yahoo Finance; US and crypto quotes use Finnhub when you add a key. Heatmaps are TradingView widgets (S&P 500, Nasdaq 100, Dow 30, SENSEX, crypto) and load only while that view is open.
- Holdings and your choice of visuals stay in your editor's local extension state; the Finnhub key is kept in the editor's secret storage. No telemetry.

## Known limitations

- Yahoo Finance is an unofficial API; data can be delayed. Not financial advice.
- No exchange holiday calendar, and no NIFTY heatmap (TradingView has none).

## Development

```sh
npm ci
npm run compile
npm test                          # unit tests
npm run test:integration          # VS Code (macOS)
npm run test:integration:cursor   # Cursor (macOS)
npm run vsix
```

## Releasing

Creating a GitHub release publishes to the VS Code Marketplace and Open VSX and attaches the `.vsix`.

1. Bump `version` in `package.json`, add a `CHANGELOG.md` entry, run all tests locally, push to `main`.
2. Create a release tagged `vX.Y.Z` (must match `version`). Pre-releases publish nothing.
3. If a store fails, re-run Actions → Publish → "Run workflow" with the tag.

Needs repository secrets `VSCE_PAT` (Marketplace) and `OVSX_PAT` (Open VSX).

## License

MIT, see [LICENSE](LICENSE).

![VS Code 1.85+](https://img.shields.io/badge/VS%20Code-1.85%2B-0078d7)
![Cursor supported](https://img.shields.io/badge/Cursor-supported-000000)
