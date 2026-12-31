# Changelog

All notable changes to Stonks Watch are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [2.5.0] - 2026-12-31

### Added

- **Import from your broker.** The panel's new **Import** button, or **Stonks: Import Holdings**, reads a CSV or Excel (`.xlsx`) file. Files of 15 brokers are recognised: Fidelity, Schwab, Robinhood, E*TRADE, Merrill, J.P. Morgan / Chase, Interactive Brokers, M1 Finance, tastytrade, Coinbase, Zerodha, Groww, Angel One, ICICI Direct and Fyers. In any other file of holdings you match the columns yourself; it needs a symbol or ISIN, a quantity and a purchase price or total cost.
- **Review before saving.** Symbols and ISINs are checked for a price first, what cannot be imported is listed with the reason, and nothing is saved until you confirm.
- **Holdings you already have.** Replace the ones from this broker's earlier imports, delete all, or keep everything and add. The screen names what will be gone, also when the file is from another account of the same broker, and the message after the import offers **Undo**.
- **One row per account.** A stock held in two accounts stays two rows, each with its account and broker below the symbol. Of an account number at most the last four digits are kept.

### Fixed

- **Quotes of holdings just added** could show as failed before they had been fetched. They now show as loading.
- **Coins priced from the wrong listing.** Uniswap, Arbitrum, Toncoin and about 130 other coins that Yahoo Finance lists under their ticker followed by a number now get the right coin's price. Some of these tickers showed another coin before: for example `BAN` was Banano and is now Comedian, `BR` was BOHR and is now Bedrock, `SKY` was Skycoin and is now Sky, and `STRK` was Strike and is now Starknet. If you hold one of those older coins, it is now shown with the other coin's price.
- **BSE shares with few trades** could show another company's chart: that of the NSE share with the same letters. The NSE prices are no longer used when they are clearly different from those on BSE.

## [2.0.0] - 2026-12-22

### Added

- **Visuals.** The panel's new **Add visual** button lets you add, remove and reorder 11 visuals: allocation donut, market pie, profit and loss bars, profit pie, holdings map, key figures, daily profit columns, mix over time, a day-by-day calendar, weekday pattern, and sparklines in the holdings table. Key figures, the allocation donut and daily profit columns are on to begin with. Your choice is saved and shared by the Stocks and Crypto views. With **Hide amounts** on, they show percentages only.
- **Profit and loss marker** on the value chart, measuring from break-even to the latest value.

### Changed

- **New look.** The panel has a blueprint design that is the same in every editor theme, with its own bundled fonts (IBM Plex). The heatmaps are always dark to match.

### Performance

- **Only the visuals you add are fetched and computed,** and only while the panel is visible. Pies, bars and the holdings map use the quotes already loaded; the others share the price history, normally one request per holding, reused for an hour. The three months for the calendar and the weekday pattern are requested apart from the month the 15D and 30D chart and status bar use. With no visuals added, the panel makes the same requests as before.

## [1.2.0] - 2026-12-02

### Added

- **Status bar duration.** The new `stonks.statusBarDuration` setting (and **Set Status Bar P/L Duration** command) chooses the change the status bar shows: `1D` (today), `15D`, `30D` or `Total` (the default, as before). Other than `Total` the number is prefixed with the duration, e.g. `Stocks 30D +2.10% | Crypto 30D -1.20%`. The 15D and 30D figures compare the current value with the value at the start of the window, and count a holding bought inside it from its buy price. The tooltip adds a matching line. The price history they need is fetched only while one of them is selected.
- **Pre-market and after-hours prices.** The panel's Stocks view has a **Pre/after-market** button that fetches the US holdings' extended-hours prices (Yahoo Finance) and adds a **Pre/After** column after Day %: the price, its change against the previous close (pre-market) or the close (after hours), tagged `PRE` or `AFTER`, with the time of the reading in the tooltip. Outside the regular session only: it shows the last after-hours price overnight and at the weekend (tagged with the weekday), and nothing while the market is open. The new `stonks.extendedHours` setting (off by default) fetches them automatically on each refresh while the panel is open, and never with it closed. Display only: totals, P/L, the chart and the status bar are unchanged.

### Fixed

- **Chart colours.** The chart line and its fill are green above break-even and red below it, changing colour exactly where the line crosses: 0% in the P/L % chart, and the amount invested (drawn as a faint dashed line) in the value chart. Before, the whole chart took one colour from its first and last points, so a chart that ended lower was red even where it was in profit.
- **Markets table could stay empty after switching views.** Switching between Stocks and Crypto when the other view's quotes were already known could leave its Markets table empty until the next refresh.

## [1.0.0] - 2026-10-26

First public release.

### Added

- **Status bar profit/loss.** One item with your total profit or loss since purchase, as a percentage: `Stocks +4.21% | Crypto -1.30%` when you hold both. The tooltip has the details, and notes which markets are closed.
- **Pinned tickers.** Pin any holding, index or coin to the status bar (`AAPL $231.40 +0.67%`) with **Pin Ticker to Status Bar**, and remove it with **Unpin Ticker from Status Bar**.
- **Portfolio panel.** A Stocks | Crypto switcher where each view has its own totals, holdings table and Markets table (the NIFTY 50, SENSEX, NIFTY BANK, S&P 500, Dow Jones and Nasdaq Composite indices for Stocks; BTC, ETH, SOL, BNB and XRP for Crypto), plus an INR | USD toggle.
- **Value chart.** A 1D, 15D and 30D chart of your portfolio value, drawn from the holdings you had on each day.
- **Heatmap view.** TradingView market heatmaps for the S&P 500, Nasdaq 100, Dow 30, SENSEX and crypto coins. They load only while the view is shown and need network access.
- **Holdings.** Add, edit and remove holdings on the NSE, the BSE, US markets and crypto, with a quantity, a buy price and an optional buy date. Totals are shown in INR or USD, converted with the live USDINR rate.
- **Data sources.** Yahoo Finance by default. An optional free Finnhub API key (kept in the editor's secret storage) is used first for US and crypto quotes, with Yahoo as the fallback.
- **Hide amounts mode.** Shows percentages only, with no quantities, prices or amounts.
- **Settings.** `stonks.baseCurrency` (INR or USD), `stonks.refreshIntervalSeconds` (default 60, minimum 15) and `stonks.hideAmounts`.
- **Commands.** Open Portfolio, Add Holding, Edit Holding, Remove Holding, Toggle Hide Amounts, Set Base Currency, Set Refresh Interval, Pin Ticker to Status Bar, Unpin Ticker from Status Bar, Refresh, Set Finnhub API Key and Clear Finnhub API Key, all under the **Stonks** category.
- **Works in Cursor** as well as VS Code.

### Performance

- **Closed markets are not refreshed.** NSE and BSE quotes stop outside 09:15 to 15:30 IST, and US quotes outside 09:30 to 16:00 Eastern time (daylight saving included). One last fetch after the close captures the final price, and the last close stays on screen. Crypto refreshes around the clock; currency rates at most every 15 minutes. Holidays are not modelled, so an exchange holiday is treated as an open day.
- **Fewer requests in the background.** A window that is not focused refreshes 5 times less often, and refreshes at once when you come back to it if its data is stale. If nothing needs fetching there are no timers running, only a single wake-up at the next market open.
- **One fetch for all windows.** Editor windows share one quote cache, so a quote fetched by one window is reused by the others.
- **Fast start.** The status bar shows the last known numbers right after the editor starts, before any network request.
- **Politeness.** Duplicate symbols are fetched once, requests run a few at a time, and the extension backs off after an HTTP 429 (too many requests) reply.
- **No wasted work.** The status bar and the panel are updated only when something changed.
