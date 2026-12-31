import { buildXlsx } from './xlsxBuilder';

/**
 * Broker files for the import tests. The layouts follow what is known of the real ones; every account, person and amount
 * is invented.
 */
export interface Sample {
  /** The broker that must recognise it. */
  broker: string;
  fileName: string;
  bytes: Uint8Array;
  /** Account numbers and personal details in the file. None of them may show up in what is read from it. */
  secrets: string[];
}

const csv = (broker: string, fileName: string, lines: string[], secrets: string[] = []): Sample => ({ broker, fileName, bytes: Buffer.from(lines.join('\r\n')), secrets });
/** Like Schwab and Merrill: every cell in quotes. */
const quoted = (...cells: string[]): string => cells.map((c) => `"${c}"`).join(',');

export const FIDELITY_HEADER = "Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Today's Gain/Loss Dollar,Today's Gain/Loss Percent,Total Gain/Loss Dollar,Total Gain/Loss Percent,Percent Of Account,Cost Basis Total,Average Cost Basis,Type";
const SCHWAB_HEADER = quoted('Symbol', 'Description', 'Qty (Quantity)', 'Price', 'Price Chng % (Price Change %)', 'Mkt Val (Market Value)', 'Cost Basis', 'Gain $ (Gain/Loss $)', 'Ratings', 'Reinvest?', '% of Acct (% of Account)', 'Security Type');
const SCHWAB_ALL_HEADER = quoted('Symbol', 'Description', 'Quantity', 'Price', 'Price Change %', 'Market Value', 'Cost Basis', 'Gain/Loss $', 'Ratings', 'Reinvest Dividends?', '% Of Account', 'Security Type');
const schwabTitle = (title: string): string => quoted(title, ...Array<string>(11).fill(''));
export const ROBINHOOD_HEADER = 'Activity Date,Process Date,Settle Date,Instrument,Description,Trans Code,Quantity,Price,Amount';
export const COINBASE_HEADER = 'ID,Timestamp,Transaction Type,Asset,Quantity Transacted,Price Currency,Price at Transaction,Subtotal,Total (inclusive of fees and/or spread),Fees and/or Spread,Notes';

export const SAMPLES = {
  fidelity: csv('Fidelity', 'Portfolio_Positions_Jan-15-2026.csv', [
    FIDELITY_HEADER,
    'X00098761,Individual,SPAXX**,HELD IN MONEY MARKET,,,,$900.10,,,,,9.00%,,,Cash,',
    'X00098761,Individual,NVDA,NVIDIA CORPORATION,40,$150.00,+$1.00,$6000.00,+$40.00,+0.67%,+$2000.00,+50.00%,60.00%,$4000.00,$100.00,Cash,',
    'X00098761,Individual,NVDA,NVIDIA CORPORATION,10,$150.00,+$1.00,$1500.00,+$10.00,+0.67%,+$100.00,+7.14%,15.00%,$1400.00,$140.00,Margin,',
    'X00098761,Individual, -NVDA260618C200,NVDA JUN 18 2026 $200 CALL,-1,$3.10,-$0.20,-$310.00,+$20.00,+6.06%,+$95.00,+23.46%,-1.23%,$405.00,$4.05,Margin,',
    'X00098761,Individual,912797XY1,UNITED STATES TREAS BILLS ZERO CPN 0.00000% 06/11/2026,3000,$99.00,$0.00,$2970.00,$0.00,0.00%,+$20.00,+0.68%,10.00%,$2950.00,$98.33,Cash,',
    'X00098761,Individual,Pending Activity,,,,,$-25.00,,,,,,,,,',
    '200098762,ROTH IRA,NVDA,NVIDIA CORPORATION,3,$150.00,+$1.00,$450.00,+$3.00,+0.67%,+$90.00,+25.00%,30.00%,$360.00,$120.00,Cash,',
    '200098762,ROTH IRA,FXAIX,FIDELITY 500 INDEX FUND,8.5,$210.00,-$0.66,$1785.00,-$5.61,-0.31%,+$85.00,+5.00%,70.00%,$1700.00,$200.00,Cash,',
    '200098762,ROTH IRA,XYZQ,NO COST KNOWN INC,7,$10.00,$0.00,$70.00,$0.00,0.00%,--,--,1.00%,--,--,Cash,',
    '"This invented text stands where the disclaimers are, about 5 lines of it."',
    '"Date downloaded Jan-15-2026 10:42 a.m ET"',
  ], ['00098761', '200098762']),

  schwab: csv('Schwab', 'Individual-Positions-2026-01-15-101112.csv', [
    schwabTitle('Positions for account Individual ...761 as of 04:10 PM ET, 2026/01/15'),
    '',
    SCHWAB_HEADER,
    quoted('COST', 'COSTCO WHOLESALE CORP', '4', '$900.00', '0.4%', '$3,600.00', '$2,600.00', '$1,000.00', 'B', 'No', '35.9%', 'Equity'),
    quoted('BRK/B', 'BERKSHIRE HATHAWAY INC CLASS B', '5', '$500.00', '-0.2%', '$2,500.00', '$2,000.00', '$500.00', 'B', 'No', '16.2%', 'Equity'),
    quoted('SCHB', 'SCHWAB US BROAD MARKET ETF', '1,200', '$25.00', '0.1%', '$30,000.00', '$24,000.00', '$6,000.00', '--', 'Yes', '19.5%', 'ETFs & Closed End Funds'),
    quoted('SWPPX', 'SCHWAB S&P 500 INDEX', '50.5', '$15.00', '-0.3%', '$757.50', 'Incomplete', 'N/A', '--', 'Yes', '3.5%', 'Mutual Fund'),
    quoted('COST 06/18/2026 950.00 C', 'CALL COSTCO WHSL CORP $950 EXP 06/18/26', '-1', '$1.20', '5%', '-$120.00', '-$310.00', '$190.00', '--', '--', '-0.8%', 'Option'),
    quoted('91282CXY6', 'US TREASURY NOTE 4.125% 11/30/2028', '2,000', '$100.12', '0%', '$2,002.40', '$1,990.00', '$12.40', '--', '--', '14.1%', 'Fixed Income'),
    quoted('Cash & Cash Investments', '--', '--', '--', '--', '$812.40', '--', '--', '--', '--', '5.7%', 'Cash and Money Market'),
    quoted('Positions Total', '', '--', '--', '--', '$39,552.30', '$30,280.00', '--', '--', '--', '--', '--'),
  ]),

  schwabAll: csv('Schwab', 'All-Accounts-Positions-2026-01-15-101112.csv', [
    schwabTitle('Positions for CUSTACCS as of 04:10 PM ET, 01/15/2026'),
    schwabTitle('Individual ...761'),
    SCHWAB_ALL_HEADER,
    quoted('COST', 'COSTCO WHOLESALE CORP', '4', '$900.00', '0.4%', '$3,600.00', '$2,600.00', '$1,000.00', 'B', 'No', '62.5%', 'Equity'),
    quoted('Cash & Cash Investments', '--', '--', '--', '--', '$583.10', '--', '--', '--', '--', '37.5%', 'Cash and Money Market'),
    quoted('Account Total', '--', '--', '--', '--', '$4,183.10', '$2,600.00', '$1,000.00', '--', '--', '--', '--'),
    schwabTitle('Individual ...762'),
    SCHWAB_ALL_HEADER,
    quoted('COST', 'COSTCO WHOLESALE CORP', '2', '$900.00', '0.4%', '$1,800.00', '$1,500.00', '$300.00', 'B', 'No', '90.0%', 'Equity'),
    schwabTitle('Roth IRA ...763'),
    SCHWAB_ALL_HEADER,
    quoted('KR', 'KROGER CO', '12.5', '$60.00', '-1.22%', '$750.00', '$500.00', '$250.00', 'B', 'Yes', '79.9%', 'Equity'),
    quoted('Account Total', '--', '--', '--', '--', '$750.00', '$500.00', '$250.00', '--', '--', '--', '--'),
  ]),

  etrade: csv('E*TRADE', 'PortfolioDownload.csv', [
    'Account Summary',
    "Account,Net Account Value,Total Gain $,Total Gain %,Day's Gain Unrealized $,Day's Gain Unrealized %,Available For Withdrawal,Cash Purchasing Power",
    '"Individual Brokerage -8761",9000.00,2000.00,50.00,24.60,0.29,500.00,500.00',
    '',
    'View Summary - All Positions',
    'Filters applied: ',
    'Symbol,Security type(s),Sort by,Sort order,',
    ',All,Symbol,Asc,',
    '',
    "Symbol,Last Price $,Change $,Change %,Quantity,Price Paid $,Day's Gain $,Total Gain $,Total Gain %,Value $",
    'AMD,120.00,1.20,0.89,30.0000,80.50,24.00,1185.00,49.07,3600.0000',
    'QQQ,520.10,-2.10,-0.40,10.0000,0.00,-21.00,0.00,0.00,5201.0000',
    "AMD Jun 18 '26 $150 Call,12.40,0.60,5.08,1.0000,9.80,60.00,260.00,26.53,1240.0000",
    'CASH,,,,,,,,,500.00,',
    'TOTAL,,,,,,,,,10541.00,',
    'Generated at Jan 15 2026 04:33 PM ET',
  ]),

  merrill: csv('Merrill', 'ExportData15012026101112.csv', [
    quoted('COB Date', 'Security #', 'Symbol', 'CUSIP #', 'Security Description', 'Account Nickname', 'Account Registration', 'Account #', 'Quantity', 'Price ($)', 'Value ($)', 'Unrealized Gain/Loss ($)', 'Unrealized Gain/Loss (%)', 'Accrued Interest ($)'),
    quoted('1/15/2026', '2000001', 'PEP', '713448108', 'PEPSICO INC', '--', 'CMA-Edge', '7XX-98761', '20', '150.00', '3,000.00', '600.00', '25.00', '--'),
    quoted('1/15/2026', '2000002', 'PFE', '717081103', 'PFIZER INC', '--', 'CMA-Edge', '7XX-98761', '100', '25.00', '2,500.00', '(1,500.00)', '-37.50', '--'),
    quoted('1/15/2026', '2000003', 'PEP', '713448108', 'PEPSICO INC', 'Kids', 'CMA-Edge', '7XX-98762', '2', '150.00', '300.00', '--', '--', '--'),
    quoted('1/15/2026', '2000004', '', '912828XY0', 'US TREASURY NOTE 1.375% 10/15/2026', '--', 'CMA-Edge', '7XX-98761', '1,000', '96.40', '964.00', '-21.00', '-2.13', '4.10'),
    quoted('1/15/2026', '2000005', '--', '--', 'ML BANK DEPOSIT PROGRAM', '--', 'CMA-Edge', '7XX-98761', '1,250.00', '1.00', '1,250.00', '--', '--', '--'),
  ], ['98761', '98762']),

  jpMorgan: csv('J.P. Morgan / Chase', 'positions.csv', [
    '\ufeffAsset Class,Asset Strategy,Asset Strategy Detail,Description,Ticker,CUSIP,Quantity,Base CCY,Price,Local CCY,Value,Unit Cost,Cost,Unrealized G/L Amt,Unrealized Gain/Loss (%),Pricing Date,Acquisition Date',
    'Equity,US Large Cap Equity,,HOME DEPOT INC,HD,437076102,6,USD,400.00,USD,2400.00,300.00,1800.00,600.00,33.33,01/15/2026,03/04/2024',
    'Equity,US Large Cap Equity,,VISA INC CLASS A,V,92826C839,2.5,USD,320.00,USD,800.00,200.00,500.00,300.00,60.00,01/15/2026,Multiple',
    'Equity,Non-US Equity,,INVENTED FOREIGN PLC,INVF,G00000000,10,USD,5.00,GBP,65.00,4.00,40.00,10.00,25.00,01/15/2026,',
    'Fixed Income & Cash,Cash & Short Term,,JPMORGAN CHASE DEPOSIT SWEEP,QACDS,,410.55,USD,1.00,USD,410.55,1.00,410.55,0.00,0.00,01/15/2026,',
    'Fixed Income & Cash,Cash & Short Term,,US DOLLAR,,,12.00,USD,1.00,USD,12.00,1.00,12.00,0.00,0.00,01/15/2026,',
    'Fixed Income & Cash,US Fixed Income,,INVENTED CORP 5% 2030,,00000AXY8,1000,USD,99.00,USD,990.00,98.00,980.00,10.00,1.02,01/15/2026,',
    'FOOTNOTES,,,,,,,,,,,,,,,,',
    'Equity,US Large Cap Equity,,NOT A POSITION,NOPE,,1,USD,1.00,USD,1.00,1.00,1.00,0.00,0.00,,',
  ]),

  ibkrActivity: csv('Interactive Brokers', 'U0098761_20260115.csv', [
    'Statement,Header,Field Name,Field Value',
    'Statement,Data,BrokerName,Interactive Brokers',
    'Account Information,Header,Field Name,Field Value',
    'Account Information,Data,Name,Invented Person',
    'Account Information,Data,Account,U0098761',
    'Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Mult,Cost Price,Cost Basis,Close Price,Value,Unrealized P/L,Code',
    'Open Positions,Data,Summary,Stocks,USD,ADBE,"1,000",1,350.5,350500,400,400000,49500,',
    'Open Positions,Data,Lot,Stocks,USD,ADBE,600,1,350,210000,400,240000,30000,',
    'Open Positions,Data,Lot,Stocks,USD,ADBE,400,1,351.25,140500,400,160000,19500,',
    'Open Positions,Data,Summary,Stocks,USD,BRK B,4,1,400,1600,500,2000,400,',
    'Open Positions,Data,Summary,Stocks,USD,VUAA,5,1,80,400,100,500,100,',
    'Open Positions,Data,Summary,Stocks,INR,INFY,15,1,1400,21000,1500,22500,1500,',
    'Open Positions,Data,Summary,Stocks,HKD,700,25,1,320,8000,400,10000,2000,',
    'Open Positions,Data,Summary,Stocks,USD,TSLA,-3,1,200,-600,250,-750,-150,',
    'Open Positions,Data,Summary,Equity and Index Options,USD,ADBE 18JUN26 400 C,1,100,2,200,1,100,-100,',
    'Open Positions,SubTotal,,Stocks,USD,ADBE,1000,,,350500,,400000,49500,',
    'Open Positions,Total,,Stocks,USD,,,,,352500,,402500,50000,',
    'Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Proceeds',
    'Trades,Data,Order,Stocks,USD,ORCL,"2026-01-03, 14:31:00",2,220,-440',
    'Financial Instrument Information,Header,Asset Category,Symbol,Description,Conid,Security ID,Listing Exch,Multiplier,Type,Code',
    'Financial Instrument Information,Data,Stocks,ADBE,ADOBE INC,1000001,US00724F1012,NASDAQ,1,COMMON,',
    'Financial Instrument Information,Data,Stocks,VUAA,VANG S&P500 USDA,1000002,IE00BFMXXD54,LSEETF,1,ETF,',
  ], ['0098761', 'Invented Person']),

  ibkrFlex: csv('Interactive Brokers', 'Open_Positions.csv', [
    'ClientAccountID,AccountAlias,CurrencyPrimary,AssetClass,Symbol,Description,ISIN,ListingExchange,Position,MarkPrice,CostBasisPrice,CostBasisMoney,LevelOfDetail,Side',
    'U0098761,,USD,STK,ADBE,ADOBE INC,US00724F1012,NASDAQ,10,400,350,3500,SUMMARY,Long',
    'U0098761,,USD,STK,ADBE,ADOBE INC,US00724F1012,NASDAQ,10,400,350,3500,LOT,Long',
    'U0098762,,USD,STK,ADBE,ADOBE INC,US00724F1012,NASDAQ,4,400,,1000,SUMMARY,Long',
    'U0098762,,USD,STK,ORCL,ORACLE CORP,US68389X1054,NYSE,2,150,100,200,LOT,Long',
    'U0098762,,USD,STK,ORCL,ORACLE CORP,US68389X1054,NYSE,3,150,120,360,LOT,Long',
    'U0098762,,USD,STK,TSLA,TESLA INC,US88160R1014,NASDAQ,3,400,200,600,SUMMARY,Short',
    'U0098762,,EUR,STK,ASML,ASML HOLDING NV,NL0010273215,AEB,1,700,600,600,SUMMARY,Long',
    'U0098762,,USD,OPT,ADBE  260618C00400000,ADBE 18JUN26 400 C,,CBOE,2,1,0.7,140,SUMMARY,Long',
  ], ['0098761', '0098762']),

  m1: csv('M1 Finance', 'Holdings-Jan-15-2026.csv', [
    'Symbol,Name,Quantity,Avg. Price,Cost Basis,Unrealized Gain ($),Unrealized Gain (%),Value',
    'VOO,Vanguard S&P 500 ETF,2.5,400.00,"1,000.00",250.00,25.00,"1,250.00"',
    'SCHD,Schwab US Dividend Equity ETF,40,25.13,"1,005.00",75.00,7.46,"1,080.00"',
  ]),

  m1Lots: csv('M1 Finance', 'open-tax-lots.csv', [
    'SYMBOL,CUSIP,ACQ DT,QTY,LT/ST,WASH SALE INDICATOR,M1 TAX LOT ID,UGL,COST BASIS',
    'VOO,922908363,2025-03-10,1,ST,N,900098761,50.00,450.00',
    'VOO,922908363,2023-06-01,3,LT,N,900098762,300.00,1050.00',
    'SCHD,808524797,2024-02-02,10,LT,N,900098763,20.00,250.00',
  ], ['900098761', '900098762', '900098763']),

  tastytrade: csv('tastytrade', 'tastytrade_positions_x5WT98761_260115.csv', [
    'Account,Symbol,Type,Quantity,Exp Date,DTE,Strike Price,Call/Put,Underlying Last Price,P/L Open,Trade Price,Delta,Cost,Net Liq',
    '5WT98761,PLTR,STOCK,100,,,,,150.00,"5,000.00",-100.00,100,"-10,000.00","15,000.00"',
    '5WT98761,F,EQUITY,50,,,,,12.00,100.00,,50,-500.00,600.00',
    '5WT98761,PLTR  260618C00200000,OPTION,-1,Jun 18 2026,154d,200,CALL,150.00,20.00,3.00,-20,300.00,-280.00',
    '5WT98761,/ESH6,FUTURES,1,Mar 20 2026,64d,,,6000.00,20.00,-5900.00,50,0.00,0.00',
  ], ['598761', '98761']),

  robinhood: csv('Robinhood', 'robinhood-98761.csv', [
    ROBINHOOD_HEADER,
    '6/20/2025,6/20/2025,6/23/2025,HOOD,"Robinhood Markets\nCUSIP: 770700102",Sell,5,$80.00,$400.00',
    '6/10/2025,6/10/2025,6/10/2025,HOOD,"Cash Div: R/D 2025-06-01 P/D 2025-06-10",CDIV,,,$1.10',
    '3/03/2025,3/03/2025,3/04/2025,HOOD,"Robinhood Markets\nCUSIP: 770700102",Buy,10,$45.00,($450.00)',
    '2/03/2025,2/03/2025,2/04/2025,HOOD,"Robinhood Markets\nCUSIP: 770700102",Buy,10,$40.00,($400.00)',
    '1/02/2025,1/02/2025,1/02/2025,,ACH Deposit,ACH,,,"$1,000.00"',
    ',,,,,,,,,"This invented text stands where the disclaimer is."',
  ]),

  coinbase: csv('Coinbase', 'coinbase-98761.csv', [
    '',
    'Transactions',
    'User,Invented Person,00000000-0000-0000-0000-000000098761',
    COINBASE_HEADER,
    'a3,2025-03-03 09:00:00 UTC,Sell,BTC,-0.1,USD,$90000.00,$9000.00,$8950.00,-$50.00,Sold 0.1 BTC for 8950 USD',
    'a2,2025-02-02 09:00:00 UTC,Buy,ETH,2,USD,$3000.00,$6000.00,$6060.00,$60.00,Bought 2 ETH for 6060 USD',
    'a1,2025-01-01 09:00:00 UTC,Buy,BTC,0.5,USD,$80000.00,$40000.00,$40200.00,$200.00,Bought 0.5 BTC for 40200 USD',
    'a0,2024-12-31 09:00:00 UTC,Deposit,USD,60000,USD,$1.00,$60000.00,$60000.00,$0.00,Deposit from bank',
  ], ['98761', 'Invented Person']),

  zerodhaKite: csv('Zerodha', 'holdings.csv', [
    '"Instrument","Qty.","Avg. cost","LTP","Invested","Cur. val","P&L","Net chg.","Day chg."',
    '"TATASTEEL-BE",200,120.55,150,24110,30000,5890,24.43,0.5',
    '"NIFTYBEES",15,210,260,3150,3900,750,23.81,0.1',
    '"M&M",4,1500.25,3000,6001,12000,5999,99.97,-0.2',
    '"736GS2052-GS",100,99,101,9900,10100,200,2.02,0',
  ]),

  zerodhaConsole: {
    broker: 'Zerodha',
    fileName: 'holdings-ZZ98761.xlsx',
    secrets: ['98761'],
    bytes: (() => {
      const header = [null, 'Symbol', 'ISIN', 'Sector', 'Quantity Available', 'Quantity Discrepant', 'Quantity Long Term', 'Quantity Pledged (Margin)', 'Quantity Pledged (Loan)', 'Average Price', 'Previous Closing Price', 'Unrealized P&L', 'Unrealized P&L Pct.'];
      const top = [[null, 'Client ID', 'ZZ98761'], [null, 'Equity Holdings Statement as on 2026-01-15'], [null, 'Invested Value', 14250], [null, 'Present Value', 20000]];
      const stocks = [
        [null, 'TATASTEEL', 'INE081A01020', 'STEEL', 60, 0, 50, 30, 10, 120.5, 150, 2950, 24.48],
        [null, 'NIFTYBEES', 'INF204KB14I2', 'ETF', 10, 0, 0, 0, 0, 220, 260, 400, 18.18],
        [null, 'NEWGIFT', 'INE000Z01011', 'OTHERS', 5, 5, 0, 0, 0, 0, 10, 50, 0],
      ];
      const funds = [[null, 'INVENTED FLEXI CAP FUND - DIRECT PLAN', 'INF000Z01AB1', null, 100.5, 0, 0, 0, 0, 50, 60, 1005, 20]];
      return buildXlsx([
        { name: 'Equity', rows: [...top, header, ...stocks] },
        { name: 'Mutual Funds', rows: [...top, header, ...funds] },
        { name: 'Combined', rows: [...top, header, ...stocks, ...funds] },
      ]);
    })(),
  },

  groww: {
    broker: 'Groww',
    fileName: 'Stocks_Holdings_Statement_9900098761_2026-01-15.xlsx',
    secrets: ['9900098761', 'Invented Person'],
    bytes: buildXlsx([
      {
        name: 'Sheet1',
        rows: [
          ['Name', 'Invented Person'],
          ['Unique Client Code', '9900098761'],
          ['Holdings statement for stocks as on 15-01-2026'],
          ['Summary'],
          ['Invested Value', 45000],
          ['Closing Value', 52000],
          ['Stock Name', 'ISIN', 'Quantity', 'Average buy price', 'Buy value', 'Closing price', 'Closing value', 'Unrealised P&L'],
          ['INFOSYS LIMITED', 'INE009A01021', 30, 1400, 42000, 1600, 48000, 6000],
          ['INVENTED GOLD ETF', 'INF000Z01CD7', 60, 50, 3000, 66.67, 4000, 1000],
          ['INVENTED 9% NCD 2030', 'INE000Z07015', 5, 1000, 5000, 1000, 5000, 0],
          ['NA', 'NA', 0, 0, 0, 0, 0, 0],
        ],
      },
    ]),
  },

  angelOne: {
    broker: 'Angel One',
    fileName: 'Holdings_Z98761.xlsx',
    secrets: ['98761'],
    bytes: buildXlsx([
      {
        name: 'Holdings',
        rows: [
          ['Your Holding Details'],
          ['Client ID', 'Z98761', 'Date of Download', '15-01-2026'],
          ['Equity Holdings Details'],
          ['Company Name', 'ISIN', 'MarketCap', 'Sector', 'Total Quantity', 'Free Quantity', 'Margin Pledged Quantity', 'Avg Trading Price', 'LTP', 'Invested Value', 'Market Value', 'Overall Gain/Loss', 'LTCG Quantity', 'LTCG Value'],
          ['INFOSYS LIMITED', 'INE009A01021', 'Large Cap', 'IT', 12, 2, 10, 1450.5, 1600, 17406, 19200, 1794, 0, 0],
          ['TATA STEEL LTD', 'INE081A01020', 'Large Cap', 'Steel', 100, 100, 0, 110, 150, 11000, 15000, 4000, 0, 0],
          ['Total', null, null, null, 112, null, null, null, null, 28406, 34200, 5794, null, null],
        ],
      },
    ]),
  },

  iciciDirect: csv('ICICI Direct', 'PortFolioEqtSummary.csv', [
    'Stock Symbol,Company Name,ISIN Code,Qty,Average Cost Price,Current Market Price,% Change over prev close,Value At Cost,Value At Market Price,Realized Profit / Loss,Unrealized Profit/Loss,Unrealized Profit/Loss %,',
    'INFTEC,INFOSYS LTD,INE009A01021,25,1300.10,1600.00,- 5.00,32502.50,40000.00,0.00,7497.50,23.07,',
    'TATSTE,TATA STEEL LIMITED,INE081A01020,40,160.00,150.00,+ 0.64,6400.00,6000.00,(10.80),-400.00,(6.25),',
  ]),

  fyers: csv('Fyers', 'holdings_report.csv', [
    'Report Title,Holding statements report',
    'Client Name,Invented Person',
    'Client ID,ZF98761',
    'PAN,ZZZZZ9876Z',
    'Date,15/01/2026',
    'Summary',
    'Total Invested,20000',
    'Current Value,25000',
    'Name,Qty,Buy price,Invested value,Current value,Unrealised P&L,Unrealised P&L %,Previous close,ISIN',
    'NSE:INFY-EQ,8,1500,12000,12800,800,6.67,1600,INE009A01021',
    'BSE:INVENTED-A,100,80,8000,12200,4200,52.5,122,INE000Z01029',
  ], ['98761', 'Invented Person', 'ZZZZZ9876Z']),

  vanguard: csv('Vanguard', 'OfxDownload.csv', [
    'Account Number,Investment Name,Symbol,Shares,Share Price,Total Value,',
    '00098761,VANGUARD TOTAL STOCK MARKET ETF,VTI,30.000,285.10,8553.00,',
    '00098761,VANGUARD FEDERAL MONEY MARKET FUND,VMFXX,1250.400,1.00,1250.40,',
  ], ['00098761']),

  upstox: {
    broker: 'Upstox',
    fileName: 'holdings_98761.xlsx',
    secrets: ['98761'],
    bytes: buildXlsx([{ name: 'HOLDING', rows: [['Client Code', '98761'], ['ISIN', 'Scrip Name', 'Current Qty', 'Free Qty', 'Freeze Qty', 'Locked Qty', 'Pledge Qty', 'Remat Qty', 'Value Date', 'Rate', 'Valuation'], ['INE009A01021', 'INFOSYS LIMITED', 5, 5, 0, 0, 0, 0, '15-01-2026', 1600, 8000]] }]),
  },

  dhan: {
    broker: 'Dhan',
    fileName: 'demat_98761.xlsx',
    secrets: ['98761'],
    bytes: buildXlsx([
      {
        name: 'Holding',
        rows: [
          ['Client ID', '1100098761'],
          ['Holding summary', 'For 15-01-2026'],
          ['Scrip Name', 'ISIN Code', 'Free Holding', 'Locked In', 'Safe Keep', 'MTF Pledge', 'Margin Pledge', 'CUSA Pledge', 'Closing Price', 'Valuation'],
          ['INFOSYS LIMITED', 'INE009A01021', 5, 0, 0, 0, 0, 0, 1600, 8000],
        ],
      },
    ]),
  },
} satisfies Record<string, Sample>;

/** Files of brokers that are not recognised: their columns have to be matched. */
export const OTHER_FILES = {
  generic: csv('', 'my stocks.csv', ['Ticker,Shares,Cost per share,Purchase date,Currency', 'ASML.AS,4,612.50,2023-05-10,EUR', 'SHOP,10,55.00,03/15/2022,USD', '7203.T,100,"2,150",2021-11-01,JPY', 'CASH,1500,,,USD', 'Total,,,,']),
  webull: csv('', 'webull_98761.csv', ['instrument_type,currency,quantity,symbol,last_price,cost_price,unrealized_profit_loss', 'EQUITY,USD,2.5,AAPL,240,227,32.5']),
  moomoo: csv('', 'Positions-98761.csv', ['Symbol,Name,Quantity,Current Price,Diluted Cost,Market Value,P/L,Currency', 'NVDA,Invented,20,150,100,3000,1000,USD', '00700,Invented,5,400,340,2000,300,HKD']),
} satisfies Record<string, Sample>;
