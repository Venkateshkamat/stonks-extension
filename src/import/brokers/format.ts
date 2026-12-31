import { Interpretation, Sheet } from '../types';

/** How to get the file, for the start screen and the readme. */
export interface ExportGuide {
  fileType: 'CSV' | 'Excel' | 'CSV or Excel';
  /** Where the export is, in one or two sentences. */
  where: string;
  /** What to watch out for with this file. */
  caveat?: string;
}

export interface BrokerFormat {
  /** Shown to the user and stored with the holdings, so it must stay the same between versions. */
  broker: string;
  /** Left out for a broker whose file is only recognised to explain why it cannot be imported. */
  guide?: ExportGuide;
  /** Reads the file when it is this broker's, which its column titles tell. Undefined when it is not, or a needed column is missing. */
  read(sheets: Sheet[]): Exclude<Interpretation, { kind: 'columns' }> | undefined;
}
