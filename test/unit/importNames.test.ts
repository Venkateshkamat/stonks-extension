import * as assert from 'assert';
import { namesDiffer } from '../../src/import/names';

/** The name in a broker's file, and what Yahoo calls the listing. */
const SAME: ReadonlyArray<readonly [string, string]> = [
  ['HDFC BANK LTD', 'HDFC Bank Limited'],
  ['HDFC Bank', 'HDFC Bank Limited'],
  ['M&M', 'Mahindra & Mahindra Limited'],
  ['MAHINDRA & MAHINDRA LTD', 'Mahindra & Mahindra Limited'],
  ['M&M FINANCIAL SERVICES', 'Mahindra & Mahindra Financial Services Limited'],
  ['L&T', 'Larsen & Toubro Limited'],
  ['LARSEN AND TOUBRO', 'Larsen & Toubro Limited'],
  ['SBI', 'State Bank of India'],
  ['STATE BANK OF INDIA', 'State Bank of India'],
  ['TCS', 'Tata Consultancy Services Limited'],
  ['BHEL', 'Bharat Heavy Electricals Limited'],
  ['LIC OF INDIA', 'Life Insurance Corporation of India'],
  ['RELIANCE INDUSTRIES LTD.', 'Reliance Industries Limited'],
  ['TATA MOTORS', 'Tata Motors Passenger Vehicles Limited'],
  ['TATA CONSULTANCY SE', 'Tata Consultancy Services Limited'],
  ['BHARAT ELECTRONICS LTD EQ', 'Bharat Electronics Limited'],
  ['Alphabet Inc CL A', 'Alphabet Inc.'],
  ['ALPHABET INC CAP STK CL C', 'Alphabet Inc.'],
  ['MICROSOFT CORP COM', 'Microsoft Corporation'],
  ['MICROSO', 'Microsoft Corporation'],
  ['AMAZON COM INC', 'Amazon.com, Inc.'],
  ['BERKSHIRE HATHAWAY INC DEL CL B NEW', 'Berkshire Hathaway Inc. New'],
  ['JP MORGAN CHASE & CO', 'JPMorgan Chase & Co.'],
  ['COCA COLA CO', 'The Coca-Cola Company'],
  ["MCDONALDS CORP", "McDonald's Corporation"],
  ['AT&T INC', 'AT&T Inc.'],
  ['IBM', 'International Business Machines Corporation'],
  ['TAIWAN SEMICONDUCTOR MFG CO LTD SPON ADS EACH REP 5 ORD', 'Taiwan Semiconductor Manufacturing Company Limited'],
  ['SPDR S&P500 ETF TR', 'SPDR S&P 500 ETF Trust'],
  ['VANGUARD INDEX FDS S&P 500 ETF SHS', 'Vanguard S&P 500 ETF'],
  ['VANGUARD TOTAL STK MKT', 'Vanguard Total Stock Market Index Fund'],
  ['FIDELITY 500 INDEX FUND', 'Fidelity 500 Index'],
  ['Bitcoin', 'Bitcoin'],
  ['Nestlé India', 'NESTLE INDIA LTD'],
];

const DIFFERENT: ReadonlyArray<readonly [string, string]> = [
  ['Zeal Aqua Ltd', 'Zeal Global Services Limited'],
  ['ZEAL GLOBAL SERVICES', 'Zeal Aqua Limited'],
  ['Focus Business Solution Ltd', 'Focus Lighting And Fixtures Limited'],
  ['META PLATFORMS INC CLASS A', 'ProShares S&P 500 Dynamic Buffer ETF'],
  ['FACEBOOK INC CLASS A', 'Meta Platforms, Inc.'],
  ['Arbitrum', 'ARbit'],
  ['Toncoin', 'TON Token'],
  ['Mantle', 'microNFT'],
  ['Uniswap', 'UNICORN Token'],
  ['TATA MOTORS LTD', 'Tata Steel Limited'],
  ['BAJAJ FINANCE LTD', 'Bajaj Finserv Ltd.'],
  ['BANK OF AMERICA CORP', 'Bank of Baroda'],
  ['INDIA CEMENTS', 'India Glycols Limited'],
  ['ADVANCED MICRO DEVICES', 'Apple Inc.'],
];

describe('Import: comparing names', () => {
  it('accepts the ways brokers write a name', () => {
    for (const [own, found] of SAME) assert.ok(!namesDiffer(own, found), `${own} / ${found}`);
  });

  it('notices another company, even one that shares its first word', () => {
    for (const [own, found] of DIFFERENT) assert.ok(namesDiffer(own, found), `${own} / ${found}`);
  });

  it('says nothing when there is nothing to compare', () => {
    for (const [own, found] of [['', 'Apple Inc.'], ['APPLE INC', ''], ['ETF TRUST', 'Apple Inc.'], ['リライアンス', 'Reliance Industries Limited']]) assert.ok(!namesDiffer(own, found), own);
  });
});
