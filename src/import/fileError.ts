/** A file that cannot be read. The message is shown to the user as it is, so it never quotes what is in the file. */
export class ImportFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportFileError';
  }
}

/** Far more than any broker export holds. Beyond these a file is hostile or not a holdings file, and would only freeze the editor. */
export const MAX_ROWS = 200_000;
export const MAX_CELLS = 5_000_000;

export function tooLargeError(): ImportFileError {
  return new ImportFileError('This file has too much in it to import. Export only your holdings and try again.');
}
