import { Currency } from './types';

/** Which change the main status bar item shows: today's, the last 15 / 30 days, or the total since purchase. */
export type StatusBarDuration = '1D' | '15D' | '30D' | 'Total';
export const STATUS_BAR_DURATIONS: readonly StatusBarDuration[] = ['1D', '15D', '30D', 'Total'];
export const DEFAULT_STATUS_BAR_DURATION: StatusBarDuration = 'Total';

export function isStatusBarDuration(v: unknown): v is StatusBarDuration {
  return typeof v === 'string' && (STATUS_BAR_DURATIONS as readonly string[]).includes(v);
}

/** The window length in days for the durations that need daily history (15D / 30D); undefined for 1D and Total. */
export function windowDays(d: StatusBarDuration): number | undefined {
  return d === '15D' ? 15 : d === '30D' ? 30 : undefined;
}

export interface Settings {
  baseCurrency: Currency;
  refreshIntervalSeconds: number;
  hideAmounts: boolean;
  statusBarDuration: StatusBarDuration;
  /** Fetch US pre-market / after-hours prices automatically while the portfolio panel is open. */
  extendedHours: boolean;
}

export const MIN_REFRESH_SECONDS = 15;
export const DEFAULT_SETTINGS: Settings = { baseCurrency: 'INR', refreshIntervalSeconds: 60, hideAmounts: false, statusBarDuration: DEFAULT_STATUS_BAR_DURATION, extendedHours: false };

/** Sanitizes raw configuration values: unknown currency -> INR, interval clamped to >= 15s, unknown duration -> Total, extendedHours only when exactly true. */
export function parseSettings(raw: { baseCurrency?: unknown; refreshIntervalSeconds?: unknown; hideAmounts?: unknown; statusBarDuration?: unknown; extendedHours?: unknown }): Settings {
  const baseCurrency: Currency = raw.baseCurrency === 'USD' ? 'USD' : 'INR';
  const n = typeof raw.refreshIntervalSeconds === 'number' && Number.isFinite(raw.refreshIntervalSeconds) ? raw.refreshIntervalSeconds : DEFAULT_SETTINGS.refreshIntervalSeconds;
  return {
    baseCurrency,
    refreshIntervalSeconds: Math.max(MIN_REFRESH_SECONDS, Math.round(n)),
    hideAmounts: raw.hideAmounts === true,
    statusBarDuration: isStatusBarDuration(raw.statusBarDuration) ? raw.statusBarDuration : DEFAULT_STATUS_BAR_DURATION,
    extendedHours: raw.extendedHours === true,
  };
}

/** Abstraction over VS Code configuration so the controller stays testable without VS Code. */
export interface SettingsSource {
  get(): Settings;
  setHideAmounts(value: boolean): PromiseLike<void>;
  setBaseCurrency(value: Currency): PromiseLike<void>;
  setRefreshIntervalSeconds(value: number): PromiseLike<void>;
  setStatusBarDuration(value: StatusBarDuration): PromiseLike<void>;
}
