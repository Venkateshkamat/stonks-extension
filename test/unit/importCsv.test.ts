import * as assert from 'assert';
import { parseCsv } from '../../src/import/csv';
import { ImportFileError } from '../../src/import/fileError';

const lines = (...l: string[]): string => l.join('\n');

describe('parseCsv', () => {
  it('reads quoted cells with delimiters, quotes and line breaks in them', () => {
    assert.deepStrictEqual(parseCsv('Symbol,Name,Price\nAAA,"Foo, Inc","1,234.50"\nBBB,"The ""Big"" Co","two\nlines"\n'), [
      ['Symbol', 'Name', 'Price'],
      ['AAA', 'Foo, Inc', '1,234.50'],
      ['BBB', 'The "Big" Co', 'two\nlines'],
    ]);
  });

  it('accepts every kind of line break, with or without one at the end', () => {
    const expected = [['a', 'b'], ['1', '2'], ['3', '4']];
    for (const br of ['\n', '\r\n', '\r']) {
      assert.deepStrictEqual(parseCsv(['a,b', '1,2', '3,4'].join(br)), expected, JSON.stringify(br));
      assert.deepStrictEqual(parseCsv(['a,b', '1,2', '3,4', ''].join(br)), expected, `${JSON.stringify(br)} at the end`);
    }
  });

  it('trims cells, also non-breaking spaces and inside quotes, and spaces around quotes', () => {
    assert.deepStrictEqual(parseCsv('\ufeffa ,\u00a0b\u00a0," c "\n1, "x, y" ,3'), [['a', 'b', 'c'], ['1', 'x, y', '3']]);
    assert.deepStrictEqual(parseCsv('a,b\n1,\u00a0"x, y"\u00a0'), [['a', 'b'], ['1', 'x, y']]);
    assert.deepStrictEqual(parseCsv('\ufeff"Symbol","Qty"\n"A","1"'), [['Symbol', 'Qty'], ['A', '1']]);
  });

  it('keeps empty cells but leaves out rows with nothing in them', () => {
    assert.deepStrictEqual(parseCsv('a,b,c\n\n,,\n"",""," "\n1,,3,\n   \n'), [['a', 'b', 'c'], ['1', '', '3', '']]);
    for (const nothing of ['', '\n\r\n', ' ', ',,,', '\ufeff']) assert.deepStrictEqual(parseCsv(nothing), [], JSON.stringify(nothing));
  });

  it('keeps quotes that are not around a cell', () => {
    assert.deepStrictEqual(parseCsv('a,b\n5" pipe,2\n"Foo" Inc,3'), [['a', 'b'], ['5" pipe', '2'], ['Foo Inc', '3']]);
  });

  describe('delimiter', () => {
    const table = [['Symbol', 'Qty', 'Price'], ['AAA', '10', '5.5'], ['BBB', '3', '7']];

    it('finds comma, semicolon and tab', () => {
      for (const d of [',', ';', '\t']) assert.deepStrictEqual(parseCsv(table.map((r) => r.join(d)).join('\n')), table, JSON.stringify(d));
    });

    it('is not misled by lines above the table', () => {
      const text = lines('Positions for account Sample as of 04:10 PM, 2025/01/15', '', 'Prepared for Sample, Person; all accounts', 'Symbol;Qty;Price', 'AAA;10;5.5', 'BBB;3;7');
      assert.deepStrictEqual(parseCsv(text).slice(-3), table);
      const comma = lines('Holdings; as of today', 'Filters: a; b; c', ...table.map((r) => r.join(',')));
      assert.deepStrictEqual(parseCsv(comma).slice(-3), table);
    });

    it('is not misled by sentences around a short table, whatever they contain', () => {
      const short = [['Symbol', 'Qty'], ['AAA', '1']];
      const sentences = ['Prices are delayed; see the site', 'Not advice, not an offer', 'Sample data; made up', 'For tests, not for use', 'All figures; all accounts', 'First, second, third', 'One; two; three'];
      for (const d of [',', ';', '\t']) {
        const table = short.map((r) => r.join(d));
        assert.deepStrictEqual(parseCsv(lines(...sentences, ...table)).slice(-2), short, `${JSON.stringify(d)} below`);
        assert.deepStrictEqual(parseCsv(lines(...table, ...sentences)).slice(0, 2), short, `${JSON.stringify(d)} above`);
      }
      assert.deepStrictEqual(parseCsv(lines('Symbol,Qty', 'AAA,1', 'Note;\u00a0delayed', 'Note;\u00a0delayed', 'Note;\u00a0delayed'))[1], ['AAA', '1'], 'a non-breaking space');
    });

    it('is not misled by many sentences or sums above a short table', () => {
      for (const above of [Array<string>(12).fill('Prices, delayed'), ['One, two, three', 'One, two, three, four', 'One, two, three'], ['Invested 1,234', 'Value 2,345', 'Gain 1,111', 'Charges 1,222']]) {
        for (const d of [';', '\t']) assert.deepStrictEqual(parseCsv(lines(...above, `Symbol${d}Qty`, `AAA${d}1`)).slice(-2), [['Symbol', 'Qty'], ['AAA', '1']], above[0]);
      }
      assert.deepStrictEqual(parseCsv('1;2,5\n3;4,5'), [['1', '2,5'], ['3', '4,5']]);
    });

    it('reads a table with a space after every delimiter below a line with another one', () => {
      const table = [['Symbol', 'Qty', 'Price'], ['AAA', '10', '5.5']];
      for (const above of ['Account:\tSample', 'Filters:a;b', 'Not a statement;', 'Not a statement; \nNo guarantee;\nMade up;', 'See a,b']) {
        for (const d of [', ', '; ']) {
          assert.deepStrictEqual(parseCsv(lines(above, ...table.map((r) => r.join(d)))).slice(-2), table, `${JSON.stringify(d)} below ${above}`);
          assert.deepStrictEqual(parseCsv(lines(above, table[0].join(d), '', table[1].join(d))).slice(-2), table, 'with a blank line in between');
        }
      }
    });

    it('does not take punctuation at the end of a line for a delimiter', () => {
      for (const br of ['\n', '\r\n']) assert.deepStrictEqual(parseCsv(['No guarantee;', 'Made up; ', 'Not advice;', 'Symbol,Qty', 'AAA,1'].join(br)).slice(-2), [['Symbol', 'Qty'], ['AAA', '1']]);
      assert.deepStrictEqual(parseCsv('Symbol,Qty\nNo guarantee;\nMade up;').slice(0, 1), [['Symbol', 'Qty']]);
    });

    it('takes the delimiter that is on more lines, then the one that is there more often', () => {
      assert.deepStrictEqual(parseCsv('A;B,x,y,z\nC;D\nE;F')[1], ['C', 'D']);
      assert.deepStrictEqual(parseCsv('A;B;C,x\nD;E;F,y'), [['A', 'B', 'C,x'], ['D', 'E', 'F,y']]);
      assert.deepStrictEqual(parseCsv('A,B,C;x\nD,E,F;y'), [['A', 'B', 'C;x'], ['D', 'E', 'F;y']]);
    });

    it('looks past many lines above the table', () => {
      assert.deepStrictEqual(parseCsv(lines(...Array<string>(40).fill('Sample'), 'Symbol;Qty', 'AAA;1')).slice(-1), [['AAA', '1']]);
      assert.deepStrictEqual(parseCsv(`${'\n'.repeat(150)}Symbol;Qty\nAAA;1`), [['Symbol', 'Qty'], ['AAA', '1']], 'blank lines are not counted');
    });

    it('is not misled by commas in amounts or quoted text', () => {
      assert.deepStrictEqual(parseCsv('Symbol\tValue\nAAA\t2,41,004.00\nBBB\t1,234.50'), [['Symbol', 'Value'], ['AAA', '2,41,004.00'], ['BBB', '1,234.50']]);
      assert.deepStrictEqual(parseCsv('Symbol;Price\nAAA;1,5\nBBB;2,5\nCCC;3,5')[1], ['AAA', '1,5']);
      assert.deepStrictEqual(parseCsv('Name;Qty\n"A, B, C";1\n"D, E, F";2')[1], ['A, B, C', '1']);
      assert.deepStrictEqual(parseCsv('Name,Qty\n"A;B;C",1\n"D;E;F",2')[1], ['A;B;C', '1']);
    });

    it('finds the comma when it is followed by a space or stands between numbers', () => {
      assert.deepStrictEqual(parseCsv('Symbol, Qty\nAAA, 10'), [['Symbol', 'Qty'], ['AAA', '10']]);
      assert.deepStrictEqual(parseCsv('1,2,3\n4,5,6'), [['1', '2', '3'], ['4', '5', '6']]);
    });

    it('handles sections of different widths', () => {
      const text = lines('Statement,Data,Title;x', 'Positions,Header,Symbol,Qty,Code', 'Positions,Data,AAA,5,O;P', 'Trades,Header,Symbol', 'Trades,Data,AAA,1,2,3,4');
      assert.deepStrictEqual(parseCsv(text).map((r) => r.length), [3, 5, 5, 3, 7]);
    });

    it('reads a single column', () => {
      assert.deepStrictEqual(parseCsv('Symbol\nAAA\nBBB'), [['Symbol'], ['AAA'], ['BBB']]);
    });
  });

  describe('a quote that is never closed', () => {
    it('only affects its own line', () => {
      assert.deepStrictEqual(parseCsv('a,b\n"Foo,1\nBBB,2\nCCC,3'), [['a', 'b'], ['Foo', '1'], ['BBB', '2'], ['CCC', '3']]);
    });

    it('does not swallow rows when later cells are quoted', () => {
      assert.deepStrictEqual(parseCsv('"a","b"\n"Foo","1\n"BBB","2"\n"CCC","3"'), [['a', 'b'], ['Foo', '1'], ['BBB', '2'], ['CCC', '3']]);
    });

    it('is noticed with every kind of line break', () => {
      for (const br of ['\n', '\r\n', '\r']) assert.deepStrictEqual(parseCsv(['a,b', '"Foo,1', '"BBB",2'].join(br)), [['a', 'b'], ['Foo', '1'], ['BBB', '2']], JSON.stringify(br));
    });

    it('is harmless as the last character', () => {
      assert.deepStrictEqual(parseCsv('a,b\n1,"'), [['a', 'b'], ['1', '']]);
    });
  });

  describe('large and hostile input', () => {
    const timed = (text: string): string[][] => {
      const start = Date.now();
      const rows = parseCsv(text);
      const ms = Date.now() - start;
      assert.ok(ms < 1500, `took ${ms} ms`);
      return rows;
    };

    it('reads 5 MB quickly', () => {
      const row = '"X00000001","Individual","AAPL","APPLE INC, COMMON","25","$227.52","+$1,938.00"\n';
      assert.strictEqual(timed(row.repeat(Math.ceil(5e6 / row.length))).length, Math.ceil(5e6 / row.length));
    });

    it('takes linear time on 5 MB of stray quotes and long runs', () => {
      const long = 'x'.repeat(60);
      const patterns = ['"', '",', '"",', '"a\n', ',"a\n"', '"" ,', '"""', '" ', 'a,"""\n', ' ', '"a""b\n', '\n', 'x', '"\n,', `"${long}\n`, `"",${long}\n`, `"${long}""\n`, `${long}"\n,"`, `"a",${long}"\n"`];
      for (const p of patterns) {
        const start = Date.now();
        try {
          parseCsv(p.repeat(Math.ceil(5e6 / p.length)));
        } catch (e) {
          // Some are over the limit of rows or cells. The ones with long lines are not, so those are read to the end.
          assert.ok(e instanceof ImportFileError, String(e));
        }
        const ms = Date.now() - start;
        assert.ok(ms < 1500, `${JSON.stringify(p.slice(0, 12))}: ${ms} ms`);
      }
    }).timeout(20_000);

    it('refuses more rows or cells than any real file has', () => {
      assert.throws(() => parseCsv('a\n'.repeat(200_001)), ImportFileError);
      assert.throws(() => parseCsv(`a${','.repeat(5_000_001)}`), ImportFileError);
    });
  });
});
