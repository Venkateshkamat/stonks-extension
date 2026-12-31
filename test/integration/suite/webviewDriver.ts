/**
 * Lets an integration test use the portfolio webview the way a person does: click its buttons, pick from its lists, type
 * in its fields and read what is on screen. The extension host cannot reach into a webview, so the driver is one more
 * script in the panel's own HTML, with the panel's nonce, so it runs under the real content-security policy. Only the
 * test puts it there; the extension ignores the messages of type "it" that the two sides use.
 */
import * as vscode from 'vscode';

const MARK = 'data-it-driver';

const SCRIPT = `(function () {
  'use strict';
  var api = window.acquireVsCodeApi();
  // The API can be taken only once, so panel.js gets the same one.
  window.acquireVsCodeApi = function () { return api; };

  function one(selector) {
    var el = document.querySelector(selector);
    if (!el) throw new Error('nothing on screen matches ' + selector);
    return el;
  }
  // Whether a person can see it: not switched off by display or visibility, and with a size.
  function seen(el) {
    var box = el.getBoundingClientRect();
    return el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true }) && box.width > 0 && box.height > 0;
  }
  function usable(selector) {
    var el = one(selector);
    if (!seen(el)) throw new Error(selector + ' is not visible');
    return el;
  }
  function styles(root) {
    return Array.prototype.map.call(root.querySelectorAll('*'), function (el) {
      var s = getComputedStyle(el);
      return [s.display, s.marginTop, s.paddingTop, s.gap, s.fontSize, s.borderTopWidth].join(' ');
    });
  }
  var ops = {
    ping: function () { return true; },
    click: function (m) {
      var el = usable(m.selector);
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') throw new Error(m.selector + ' is disabled');
      el.click();
    },
    set: function (m) {
      var el = usable(m.selector);
      el.value = m.value;
      if (el.value !== m.value) throw new Error(m.selector + ' has no value ' + m.value);
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    },
    read: function (m) {
      return Array.prototype.map.call(document.querySelectorAll(m.selector), function (el) {
        return { text: el.textContent, checked: !!el.checked, disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true', visible: seen(el) };
      });
    },
    // Whether a stylesheet is in effect: the elements look different with it switched off.
    stylesheet: function (m) {
      var link = one('link[href$="' + m.file + '"]');
      var loaded = !!link.sheet;
      var withIt = styles(one(m.root));
      link.disabled = true;
      var without = styles(one(m.root));
      link.disabled = false;
      return { loaded: loaded, changed: withIt.filter(function (s, i) { return s !== without[i]; }).length };
    },
    scripts: function () { return { importScript: typeof window.StonksImport, panelScripts: document.scripts.length }; }
  };
  window.addEventListener('message', function (event) {
    var m = event.data;
    if (!m || m.type !== 'it') return;
    var reply = { type: 'it', id: m.id };
    try { reply.value = ops[m.op](m); } catch (e) { reply.error = String(e && e.message || e); }
    api.postMessage(reply);
  });
})();`;

export interface Shown {
  text: string;
  checked: boolean;
  disabled: boolean;
  visible: boolean;
}

interface Reply {
  type: string;
  id: number;
  value?: unknown;
  error?: string;
}

export class WebviewDriver {
  private seq = 0;
  private readonly waiting = new Map<number, (reply: Reply) => void>();
  private readonly listener: vscode.Disposable;

  private constructor(private readonly webview: vscode.Webview) {
    this.listener = webview.onDidReceiveMessage((m: Reply) => {
      if (m?.type === 'it') this.waiting.get(m.id)?.(m);
    });
  }

  /** Puts the driver into an open panel, which reloads its webview; resolves once it answers. */
  static async attach(webview: vscode.Webview, timeoutMs = 60_000): Promise<WebviewDriver> {
    const driver = new WebviewDriver(webview);
    const html = webview.html;
    const nonce = /<script nonce="([^"]+)"/.exec(html)?.[1];
    if (!nonce) throw new Error('the panel HTML has no script with a nonce');
    // Once per panel: a second copy of the script would do every click twice.
    if (!html.includes(MARK)) webview.html = html.replace('<script nonce="', () => `<script ${MARK} nonce="${nonce}">${SCRIPT}</script>\n<script nonce="`);
    const end = Date.now() + timeoutMs;
    // A message posted while the webview loads is lost, so ask until there is an answer.
    for (;;) {
      try {
        await driver.send('ping', {}, 250);
        return driver;
      } catch (e) {
        if (Date.now() > end) {
          driver.dispose();
          throw new Error(`the webview driver did not answer: ${(e as Error).message}`);
        }
      }
    }
  }

  click(selector: string): Promise<unknown> {
    return this.send('click', { selector });
  }

  /** Chooses in a list, or types into a field. */
  set(selector: string, value: string): Promise<unknown> {
    return this.send('set', { selector, value });
  }

  read(selector: string): Promise<Shown[]> {
    return this.send('read', { selector }) as Promise<Shown[]>;
  }

  async texts(selector: string): Promise<string[]> {
    return (await this.read(selector)).map((el) => el.text);
  }

  stylesheet(file: string, root: string): Promise<{ loaded: boolean; changed: number }> {
    return this.send('stylesheet', { file, root }) as Promise<{ loaded: boolean; changed: number }>;
  }

  scripts(): Promise<{ importScript: string }> {
    return this.send('scripts', {}) as Promise<{ importScript: string }>;
  }

  dispose(): void {
    this.listener.dispose();
  }

  private send(op: string, args: Record<string, string>, timeoutMs = 10_000): Promise<unknown> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`no answer from the webview to "${op} ${args.selector ?? ''}"`));
      }, timeoutMs);
      this.waiting.set(id, (reply) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        if (reply.error) reject(new Error(reply.error));
        else resolve(reply.value);
      });
      void this.webview.postMessage({ type: 'it', id, op, ...args });
    });
  }
}
