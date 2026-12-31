import * as vscode from 'vscode';
import { ImportDialogs } from '../import/session';

/** The native dialogs an import needs. */
export const importDialogs = (): ImportDialogs => ({
  async pickFile() {
    const picked = await vscode.window.showOpenDialog({
      title: 'Choose the file from your broker',
      openLabel: 'Choose',
      canSelectMany: false,
      filters: { 'CSV or Excel': ['csv', 'xlsx', 'xls', 'txt', 'tsv'], 'All files': ['*'] },
    });
    const uri = picked?.[0];
    if (!uri) return undefined;
    const { size } = await vscode.workspace.fs.stat(uri);
    return { name: uri.path.slice(uri.path.lastIndexOf('/') + 1), size, read: async () => vscode.workspace.fs.readFile(uri) };
  },
  confirm: async (text, detail, button) => (await vscode.window.showWarningMessage(text, { modal: true, detail }, button)) === button,
  notify: async (text, button) => (await vscode.window.showInformationMessage(text, ...(button ? [button] : []))) !== undefined,
});
