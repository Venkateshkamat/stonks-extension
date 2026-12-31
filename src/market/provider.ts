import { Market, ProviderId, Quote } from '../types';

/** A quote with what the provider calls the listing. Kept out of Quote: only an import looks at names, and quotes are cached and stored. */
export interface NamedQuote extends Quote {
  name?: string;
}

export interface QuoteProvider {
  readonly id: ProviderId;
  supports(market: Market): boolean;
  getQuote(symbol: string, market: Market): Promise<Quote>;
}
