import { angelOne } from './angelOne';
import { coinbase } from './coinbase';
import { etrade } from './etrade';
import { fidelity } from './fidelity';
import { BrokerFormat, ExportGuide } from './format';
import { fyers } from './fyers';
import { groww } from './groww';
import { ibkr } from './ibkr';
import { iciciDirect } from './iciciDirect';
import { jpMorgan } from './jpMorgan';
import { m1 } from './m1';
import { merrill } from './merrill';
import { dhan, upstox, vanguard } from './noPrice';
import { robinhood } from './robinhood';
import { schwab } from './schwab';
import { tastytrade } from './tastytrade';
import { zerodha } from './zerodha';

/** Every file that is recognised. Each header is specific to its broker, so the order only matters for the start screen. */
export const FORMATS: readonly BrokerFormat[] = [
  fidelity, schwab, robinhood, etrade, merrill, jpMorgan, ibkr, m1, tastytrade, coinbase,
  zerodha, groww, angelOne, iciciDirect, fyers,
  vanguard, upstox, dhan,
];

export interface SupportedBroker extends ExportGuide {
  name: string;
}

/** The brokers whose files can be imported without matching columns, for the start screen and the readme. */
export const SUPPORTED_BROKERS: readonly SupportedBroker[] = FORMATS.flatMap((f) => (f.guide ? [{ name: f.broker, ...f.guide }] : []));
