/** Just enough of an element for the webview scripts to build the page without a browser; nothing is laid out. */
export class FakeElement {
  /** The element focus() was last called on. */
  static focused: FakeElement | null = null;
  static focusOptions: unknown;
  className = '';
  value = '';
  checked = false;
  disabled = false;
  indeterminate = false;
  scrollTop = 0;
  text = '';
  children: FakeElement[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, (event?: unknown) => void>();
  dataset = {};
  parent: FakeElement | null = null;
  style = { setProperty: () => undefined };
  classList = {
    contains: (name: string) => this.className.split(' ').includes(name),
    toggle: (name: string, on: boolean) => {
      this.className = [...this.className.split(' ').filter((c) => c && c !== name), ...(on ? [name] : [])].join(' ');
    },
  };
  constructor(readonly tag: string) {}
  get childNodes() {
    return this.children;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.text = text;
    this.children = [];
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
    if (name === 'value') this.value = String(value);
  }
  focus(options?: unknown) {
    FakeElement.focused = this;
    FakeElement.focusOptions = options;
  }
  addEventListener(type: string, listener: (event?: unknown) => void) {
    this.listeners.set(type, listener);
  }
  appendChild(el: FakeElement) {
    this.children.push(el);
    el.parent = this;
  }
  replaceChildren(...kids: FakeElement[]) {
    this.text = '';
    this.children = kids;
    for (const kid of kids) kid.parent = this;
  }
  contains(el: unknown): boolean {
    return el === this || this.children.some((c) => c.contains(el));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  closest(selector: string): FakeElement | null {
    const classes = selector.slice(1);
    return this.classList.contains(classes) ? this : (this.parent?.closest(selector) ?? null);
  }
  /** Of the selectors only [data-key="..."] and classes (.a.b) are known. */
  querySelector(selector: string): FakeElement | null {
    const key = /^\[data-key="(.+)"\]$/.exec(selector)?.[1];
    const classes = /^(\.[\w-]+)+$/.test(selector) ? selector.slice(1).split('.') : undefined;
    if (key === undefined && !classes) return null;
    const match = (e: FakeElement) => (classes ? classes.every((c) => e.classList.contains(c)) : e.getAttribute('data-key') === key);
    return this.all(match)[0] ?? null;
  }
  /** Classes only, also one inside another (.a .b). Anything else finds nothing. */
  querySelectorAll(selector: string): FakeElement[] {
    if (!/^\.[\w-]+( \.[\w-]+)*$/.test(selector)) return [];
    const [first, ...rest] = selector.split(' ');
    const found = this.all((e) => e !== this && e.classList.contains(first.slice(1)));
    return rest.length ? found.flatMap((e) => e.querySelectorAll(rest.join(' '))) : found;
  }
  all(match: (el: FakeElement) => boolean): FakeElement[] {
    return [...(match(this) ? [this] : []), ...this.children.flatMap((c) => c.all(match))];
  }
}
