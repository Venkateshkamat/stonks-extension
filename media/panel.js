/* Stonks portfolio webview. Renders the pre-formatted view model posted by the extension and posts actions back.
 * All text goes through textContent / text nodes (no HTML string injection). */
(function () {
  'use strict';
  var vscode = acquireVsCodeApi();

  // Forward uncaught errors to the extension so they are visible (the webview devtools are easy to miss).
  function reportError(message) {
    try {
      vscode.postMessage({ type: 'error', message: String(message) });
    } catch (e) {
      /* nothing else to do */
    }
  }
  window.addEventListener('error', function (e) {
    reportError((e.message || 'error') + (e.filename ? ' (' + e.filename + ':' + e.lineno + ')' : ''));
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    reportError('Unhandled rejection: ' + (r && r.message ? r.message : r));
  });
  // Content-security-policy violations (ours or from the embedded widget) are collected and reported with the diag.
  var cspViolations = [];
  document.addEventListener('securitypolicyviolation', function (e) {
    if (cspViolations.length < 10) {
      var where = e.sourceFile ? ' @' + String(e.sourceFile).slice(-60) + ':' + e.lineNumber : '';
      var sample = e.sample ? ' [' + String(e.sample).slice(0, 40).replace(/\s+/g, ' ') + ']' : '';
      cspViolations.push(e.violatedDirective + ' ' + (e.blockedURI || '') + where + sample);
    }
    try {
      reportDiag();
    } catch (err) {
      /* the skeleton may not exist yet */
    }
  });
  /** Number of `selector` matches under `root`, or 0 when `gate` (default `root`) is hidden. */
  function visibleCount(root, selector, gate) {
    var section = gate || root;
    if (importer.step() && root !== elTop) return 0; // the import screen covers everything below the top bar
    if (section !== app && section.classList.contains('hidden')) return 0;
    var n = 0;
    root.querySelectorAll(selector).forEach(function (el) {
      var hiddenAncestor = el.closest('.hidden');
      if (!hiddenAncestor) n++;
    });
    return n;
  }
  function reportDiag() {
    var hm = elHeatmapBox.querySelector('.tradingview-widget-container');
    vscode.postMessage({
      type: 'diag',
      chartLib: typeof Chart !== 'undefined',
      chartRendered: !!chart,
      // Counts cover what is shown: hidden sections (the Heatmap view hides the portfolio ones) count as 0.
      pinButtons: visibleCount(app, '.pin-btn'),
      rangeButtons: visibleCount(elRange, '.seg-btn', elChartSection),
      holdingRows: visibleCount(elHoldings, 'tbody tr:not(.error-row)'),
      currencyButtons: elTop.querySelectorAll('.currency-toggle .seg-btn').length,
      viewButtons: elViews.querySelectorAll('.seg-btn').length,
      view: model ? model.view : '',
      extendedButtons: visibleCount(elTop, '.ext-btn'),
      extendedColumns: visibleCount(elHoldings, 'th.ext-col'),
      marketRows: visibleCount(elIndices, 'tbody tr:not(.error-row)'),
      heatmapContainer: !!hm,
      heatmapIframe: !!elHeatmapBox.querySelector('iframe'),
      heatmapLoaded: heatmapFrameLoaded,
      heatmapSource: heatmapMounted ? heatmapMounted.source : '',
      cspViolations: cspViolations,
      visuals: visuals.drawn(),
      importStep: importer.step(),
    });
  }
  var app = document.getElementById('app');

  /** @type {any} latest PanelModel */
  var model = null;
  /** undefined = nothing received yet, null = loading, object = ChartModel */
  var chartModel;
  var chart = null;

  // ---------- helpers ----------

  function h(tag, props) {
    var el = document.createElement(tag);
    if (props) {
      for (var k in props) {
        if (!Object.prototype.hasOwnProperty.call(props, k) || props[k] === undefined || props[k] === null) continue;
        if (k === 'class') el.className = props[k];
        else if (k === 'text') el.textContent = props[k];
        else if (k === 'onclick') el.addEventListener('click', props[k]);
        else el.setAttribute(k, props[k]);
      }
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === undefined || c === null || c === false) continue;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return el;
  }

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var ICONS = {
    eye: ['M1 8c1.3-2.7 3.7-5 7-5s5.7 2.3 7 5c-1.3 2.7-3.7 5-7 5S2.3 10.7 1 8z', 'M8 5.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z'],
    'eye-off': ['M1 8c1.3-2.7 3.7-5 7-5s5.7 2.3 7 5c-1.3 2.7-3.7 5-7 5S2.3 10.7 1 8z', 'M8 5.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z', 'M2.5 2.5l11 11'],
    clock: ['M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z', 'M8 5v3.2l2 1.3'],
    refresh: ['M13.2 8a5.2 5.2 0 1 1-1.6-3.7', 'M13.5 2.5v3.3h-3.3'],
    plus: ['M8 3v10', 'M3 8h10'],
    edit: ['M2.5 13.5l.7-3.1 7.6-7.6a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7l-7.6 7.6z', 'M9.6 4l2.4 2.4'],
    pin: ['M9.6 2.4l4 4', 'M10.3 3.1L6.6 6.4l-3 .4 5.6 5.6.4-3 3.3-3.7', 'M5.6 10.4l-3.1 3.1'],
    up: ['M8 13V3', 'M4 7l4-4 4 4'],
    down: ['M8 3v10', 'M4 9l4 4 4-4'],
    close: ['M4 4l8 8', 'M12 4l-8 8'],
    import: ['M8 2.5v7.5', 'M4.8 7L8 10.2 11.2 7', 'M2.5 10.5v3h11v-3'],
    trash: ['M3 4.5h10', 'M6 4.5V3h4v1.5', 'M4.4 4.5l.6 8.5h6l.6-8.5', 'M7 7v4', 'M9 7v4'],
  };

  function icon(name) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    ICONS[name].forEach(function (d) {
      var p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    return svg;
  }

  function iconButton(name, label, onclick, extraClass) {
    return h('button', { class: 'icon-btn' + (extraClass ? ' ' + extraClass : ''), type: 'button', title: label, 'aria-label': label, onclick: onclick }, icon(name));
  }

  /** Segmented control (radio group look): options = [{value,label}], onSelect(value). */
  function segmented(ariaLabel, options, current, onSelect, extraClass) {
    var box = h('div', { class: 'seg' + (extraClass ? ' ' + extraClass : ''), role: 'radiogroup', 'aria-label': ariaLabel });
    options.forEach(function (o) {
      var on = o.value === current;
      box.appendChild(
        h('button', {
          class: 'seg-btn' + (on ? ' on' : ''),
          type: 'button',
          role: 'radio',
          'aria-checked': on ? 'true' : 'false',
          'data-value': o.value,
          title: o.title,
          text: o.label,
          onclick: function () { if (!on) onSelect(o.value); },
        }),
      );
    });
    return box;
  }

  /** Pin / unpin toggle for a holding or market row (key = pinKey from the model). */
  function pinButton(key, pinned, name) {
    var label = (pinned ? 'Unpin ' : 'Pin ') + name + (pinned ? ' from the status bar' : ' to the status bar');
    var b = iconButton('pin', label, function () { vscode.postMessage({ type: 'togglePin', key: key }); }, 'pin-btn' + (pinned ? ' on' : ''));
    b.setAttribute('aria-pressed', pinned ? 'true' : 'false');
    return b;
  }

  function act(action, id) {
    var msg = { type: 'action', action: action };
    if (id) msg.id = id;
    // "Add holding" follows the view: Crypto pre-selects the CRYPTO market, Stocks offers NSE / BSE / US.
    if (action === 'add' && model && (model.view === 'stocks' || model.view === 'crypto')) msg.group = model.view;
    vscode.postMessage(msg);
  }

  function cell(c, extraClass) {
    var cls = [c.tone || '', extraClass || ''].join(' ').trim();
    var main = h('span', { class: cls || undefined, title: c.title, text: c.text });
    // A symbol with the account and broker it was imported from below it (cut when long; the tooltip has all of it).
    if (c.note) return h('div', { class: 'cell-noted', title: c.title }, main, h('div', { class: 'cell-note', text: c.note }));
    if (!c.tag && !c.detail) return main;
    // A price with a muted tag before it and a toned change after it (the pre-market / after-hours column).
    return h(
      'span',
      { class: 'cell-multi', title: c.title },
      c.tag ? h('span', { class: 'tag', text: c.tag }) : null,
      main,
      c.detail ? h('span', { class: ('cell-detail ' + (c.detail.tone || '')).trim(), text: c.detail.text }) : null,
    );
  }

  /** Header button: fetch the US pre-market / after-hours prices now (spins while fetching). */
  function extendedButton() {
    var ext = model.extended;
    var label = 'Pre/after-market';
    var title = ext.auto
      ? 'Fetch US pre-market and after-hours prices now (they are also fetched automatically while this panel is open)'
      : 'Fetch US pre-market and after-hours prices';
    var b = h(
      'button',
      { class: 'icon-btn labelled ext-btn' + (ext.fetching ? ' spin' : ''), type: 'button', title: title, 'aria-label': title, onclick: function () { if (!model.extended.fetching) vscode.postMessage({ type: 'fetchExtendedHours' }); } },
      icon('clock'),
      label,
    );
    b.setAttribute('aria-busy', ext.fetching ? 'true' : 'false');
    return b;
  }

  // ---------- skeleton ----------

  // Header: title, view tabs and the toolbar (empty in the Heatmap view).
  var elViews = h('div', { class: 'view-switch' });
  var elTools = h('div', { class: 'toolbar' });
  var elTop = h('header', { class: 'topbar' }, h('h1', { text: 'Stonks' }), elViews, elTools);
  var heatmapMounted = null; // { key, source } of the widget currently mounted
  var heatmapFrameLoaded = false;
  var elHeatmapControls = h('div', { class: 'heatmap-controls' });
  var elHeatmapBox = h('div', { class: 'heatmap-box' });
  var elHeatmap = h(
    'section',
    { class: 'heatmap sheet hidden' },
    elHeatmapControls,
    elHeatmapBox,
    h(
      'div',
      { class: 'heatmap-note' },
      h('a', { href: 'https://www.tradingview.com/', title: 'TradingView', rel: 'noopener noreferrer', text: 'Heatmap by TradingView' }),
      ' · live data, may be delayed',
    ),
  );
  var elStatus = h('div', { class: 'totals' });
  var elWarnings = h('ul', { class: 'warnings' });
  var elHoldings = h('section', { class: 'sheet' });
  var elChartSection = h('section', { class: 'sheet chart-sheet' });
  // The value chart is the first card of the board; visuals.js adds the cards of the user's visuals after it.
  var elBoard = h('div', { class: 'board' }, elChartSection);
  var visuals = StonksVisuals.create({
    h: h,
    icon: icon,
    board: elBoard,
    post: function (msg) { vscode.postMessage(msg); },
    changed: function (sparkColumn) {
      if (sparkColumn) renderHoldings();
      reportDiag();
    },
  });
  // Takes the place of everything below the top bar while holdings are imported.
  var importer = StonksImport.create({ h: h, cell: cell, post: function (msg) { vscode.postMessage(msg); } });
  /** What the top bar shows during an import, so that a refresh does not build it anew under the pointer. */
  var importTop = '';
  var elIndices = h('section', { class: 'sheet' });
  var elFooter = h('footer', { class: 'titleblock' });

  var RANGE_WORDS = { '1D': '1-day', '15D': '15-day', '30D': '30-day' };
  var chartTitle = h('h2', { text: '30-day chart' });
  var elRange = h('div', { class: 'range-slot' });
  var chartHead = h('div', { class: 'section-head' }, chartTitle, elRange);
  var chartCanvas = h('canvas', { role: 'img', 'aria-label': 'Portfolio value chart' });
  var chartMsg = h('div', { class: 'chart-msg', text: 'Loading chart...' });
  var chartErrors = h('div', { class: 'chart-errors' });
  var chartBox = h('div', { class: 'chart-box' }, chartCanvas, chartMsg);
  elChartSection.appendChild(chartHead);
  elChartSection.appendChild(chartBox);
  elChartSection.appendChild(chartErrors);

  app.appendChild(elTop);
  app.appendChild(importer.el);
  app.appendChild(elStatus);
  app.appendChild(elWarnings);
  app.appendChild(visuals.el);
  app.appendChild(elHoldings);
  app.appendChild(elIndices);
  app.appendChild(elHeatmap);
  app.appendChild(elFooter);

  // ---------- rendering ----------

  /** The title block bottom right: where the figures come from and when they were last updated. */
  function renderFooter() {
    var parts = [];
    if (model.view === 'heatmap') {
      parts.push(['View', 'Market heatmaps']);
    } else {
      if (model.dataSource) parts.push(['Data', model.dataSource]);
      if (model.loading) parts.push(['Status', 'Refreshing...']);
      else if (model.updated) parts.push(['Updated', model.updated]);
      if (model.fx) parts.push(['Rate', model.fx]);
      parts.push(['Base', model.baseCurrency]);
    }
    elFooter.replaceChildren.apply(
      elFooter,
      parts.map(function (p) {
        return h('div', { class: 'tb-cell' }, h('div', { class: 'tb-key', text: p[0] }), h('div', { class: 'tb-value', text: p[1] }));
      }),
    );
  }

  function hideButton() {
    var b = iconButton(model.hideAmounts ? 'eye' : 'eye-off', model.hideAmounts ? 'Show amounts' : 'Hide amounts', function () { act('toggleHide'); }, model.hideAmounts ? 'on' : '');
    b.setAttribute('aria-pressed', model.hideAmounts ? 'true' : 'false');
    return b;
  }

  function startImport() {
    vscode.postMessage({ type: 'startImport' });
  }

  function renderTop() {
    if (model.view === 'heatmap') {
      elTools.replaceChildren();
      return;
    }
    var refresh = h(
      'button',
      { class: 'icon-btn labelled' + (model.loading ? ' spin' : ''), type: 'button', title: 'Refresh', 'aria-label': 'Refresh', onclick: function () { act('refresh'); } },
      icon('refresh'),
      'Refresh',
    );
    var kids = [
      segmented(
        'Base currency',
        [{ value: 'INR', label: 'INR', title: 'Show totals in Indian rupees' }, { value: 'USD', label: 'USD', title: 'Show totals in US dollars' }],
        model.baseCurrency,
        function (c) { vscode.postMessage({ type: 'setCurrency', currency: c }); },
        'currency-toggle',
      ),
      hideButton(),
      refresh,
      model.extended && model.extended.available ? extendedButton() : null,
      visuals.addButton,
      h('button', { class: 'icon-btn labelled import-btn', type: 'button', title: 'Import holdings from a file of your broker', onclick: startImport }, icon('import'), 'Import'),
      h('button', { class: 'btn', type: 'button', onclick: function () { act('add'); } }, icon('plus'), 'Add holding'),
    ];
    elTools.replaceChildren.apply(elTools, kids.filter(Boolean));
  }

  var VIEW_OPTIONS = [
    { value: 'stocks', label: 'Stocks', title: 'NSE, BSE and US holdings' },
    { value: 'crypto', label: 'Crypto', title: 'Crypto holdings' },
    { value: 'heatmap', label: 'Heatmap', title: 'Market heatmaps by TradingView' },
  ];

  /** `current` is null during an import: no view is shown then, and each of them can be clicked to get there. */
  function renderViews(current) {
    elViews.replaceChildren(
      segmented('View', VIEW_OPTIONS, current, function (v) { vscode.postMessage({ type: 'setView', view: v }); }, 'view-toggle'),
    );
  }

  /**
   * Width of a header figure in ems of the heading font, rounded up a little per character: panel.css sizes the figures
   * and picks the number of columns with it, so that none has to wrap.
   */
  function figureEms(text) {
    var ems = 0;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      ems += ch === ',' || ch === '.' ? 0.28 : ch === '%' ? 0.9 : 0.56;
    }
    return ems;
  }

  function renderStatus() {
    var kids = [];
    if (model.empty) {
      // no summary on the empty state
    } else if (model.cards.length > 0) {
      var cards = h('div', { class: 'cards' });
      var ems = Math.max.apply(null, model.cards.map(function (c) { return figureEms(c.main.text); }));
      cards.style.setProperty('--figure-ems', ems.toFixed(2));
      model.cards.forEach(function (c) {
        cards.appendChild(
          h(
            'div',
            { class: 'card' },
            h('div', { class: 'label', text: c.label }),
            h('div', { class: 'main' }, cell(c.main)),
            c.sub ? h('div', { class: 'sub' }, cell(c.sub)) : null,
          ),
        );
      });
      kids.push(cards);
    } else if (model.statusMessage) {
      kids.push(h('div', { class: 'status-msg', text: model.statusMessage }));
    }
    elStatus.replaceChildren.apply(elStatus, kids);

    elWarnings.replaceChildren.apply(
      elWarnings,
      model.warnings.map(function (w) { return h('li', { text: w }); }),
    );
  }

  function renderHoldings() {
    if (model.empty) {
      var crypto = model.view === 'crypto';
      elHoldings.replaceChildren(
        h(
          'div',
          { class: 'empty' },
          h('div', { class: 'title', text: crypto ? 'No crypto holdings yet' : 'No stock holdings yet' }),
          h('div', {
            class: 'hint',
            text: crypto
              ? 'Track coins like BTC and ETH: add a holding to see your profit and loss.'
              : 'Track NSE, BSE and US stocks: add a holding to see your profit and loss.',
          }),
          h(
            'div',
            { class: 'import-actions' },
            h('button', { class: 'btn large', type: 'button', onclick: function () { act('add'); } }, icon('plus'), crypto ? 'Add your first crypto holding' : 'Add your first stock holding'),
            h('button', { class: 'btn large quiet', type: 'button', onclick: startImport }, icon('import'), 'Import from your broker'),
          ),
        ),
      );
      visuals.settle();
      return;
    }
    // The "30 days" sparklines, when the user has them, come before the first column of numbers.
    var sparkAt = visuals.hasSpark() ? model.columns.findIndex(function (c) { return c.align === 'right'; }) : -1;
    var headRow = h('tr');
    model.columns.forEach(function (c, i) {
      var isExt = c.label === 'Pre/After';
      if (i === sparkAt) headRow.appendChild(h('th', { class: 'spark-col', scope: 'col', text: '30 days' }));
      headRow.appendChild(
        h('th', {
          class: [c.align === 'right' ? 'right' : '', isExt ? 'ext-col' : ''].join(' ').trim() || undefined,
          scope: 'col',
          title: isExt ? 'US pre-market or after-hours price, and its change against the previous close (pre-market) or the close (after hours)' : undefined,
          text: c.label,
        }),
      );
    });
    headRow.appendChild(h('th', { scope: 'col', 'aria-label': 'Actions' }));

    var tbody = h('tbody');
    var span = model.columns.length + (sparkAt >= 0 ? 2 : 1);
    model.rows.forEach(function (r) {
      var tr = h('tr', { class: r.error ? 'has-error' : undefined });
      r.cells.forEach(function (c, i) {
        var col = model.columns[i];
        if (i === sparkAt) tr.appendChild(h('td', { class: 'spark-col' }, visuals.sparkCell(r.id)));
        var cls = [col && col.align === 'right' ? 'right' : '', i === 0 ? 'symbol' : ''].join(' ').trim();
        tr.appendChild(h('td', { class: cls || undefined }, cell(c)));
      });
      tr.appendChild(
        h(
          'td',
          { class: 'actions' },
          pinButton(r.pinKey, r.pinned, r.label),
          iconButton('edit', 'Edit ' + (r.rowLabel || r.label), function () { act('edit', r.id); }),
          iconButton('trash', 'Remove ' + (r.rowLabel || r.label), function () { act('remove', r.id); }, 'danger'),
        ),
      );
      tbody.appendChild(tr);
      if (r.error) {
        tbody.appendChild(h('tr', { class: 'error-row' }, h('td', { colspan: String(span), text: '⚠ ' + r.label + ': ' + r.error })));
      }
    });

    var kids = [h('h2', { text: 'Holdings' }), h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, headRow), tbody))];
    if (model.extended && model.extended.note) kids.push(h('div', { class: 'table-note', text: model.extended.note }));
    elHoldings.replaceChildren.apply(elHoldings, kids);
    visuals.settle();
  }

  function renderIndices() {
    var kids = [h('h2', { text: model.marketsTitle })];
    if (model.indices.length === 0) {
      var what = model.view === 'crypto' ? 'coins' : 'indices';
      kids.push(h('div', { class: 'status-msg', text: model.indicesLoading ? 'Loading ' + what + '...' : 'No ' + what + ' data.' }));
    } else {
      var groups = h('div', { class: 'index-groups' });
      model.indices.forEach(function (g) {
        var tbody = h('tbody');
        g.items.forEach(function (it) {
          tbody.appendChild(
            h(
              'tr',
              null,
              h('td', { class: 'symbol', text: it.name }),
              h('td', { class: 'right' }, cell(it.level)),
              h('td', { class: 'right' }, cell(it.change)),
              h('td', { class: 'right' }, cell(it.percent)),
              h('td', { class: 'actions' }, pinButton(it.pinKey, it.pinned, it.name)),
            ),
          );
          if (it.error) {
            tbody.appendChild(h('tr', { class: 'error-row' }, h('td', { colspan: '5', text: '⚠ ' + it.name + ': ' + it.error })));
          }
        });
        groups.appendChild(
          h(
            'div',
            null,
            g.region === 'Crypto' ? null : h('h3', { text: g.region }),
            h(
              'div',
              { class: 'table-wrap' },
              h(
                'table',
                null,
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', { text: model.marketsNameLabel }),
                    h('th', { class: 'right', text: model.marketsLevelLabel }),
                    h('th', { class: 'right', text: 'Change' }),
                    h('th', { class: 'right', text: 'Change %' }),
                    h('th', { scope: 'col', 'aria-label': 'Pin to status bar' }),
                  ),
                ),
                tbody,
              ),
            ),
          ),
        );
      });
      kids.push(groups);
    }
    elIndices.replaceChildren.apply(elIndices, kids);
  }

  function render() {
    if (importer.step()) {
      renderImportTop();
      return;
    }
    // Most of the page is built anew, but what visuals.js owns is put back as it was: give it the focus back too.
    var focused = document.activeElement;
    // The focus is put on the Import button when an import is over, and new quotes follow at once: it stays there.
    var onImport = !!focused && focused === elTools.querySelector('.import-btn');
    renderView();
    if (onImport) focused = elTools.querySelector('.import-btn') || focused;
    if (focused !== document.activeElement && focused !== document.body && app.contains(focused)) focused.focus({ preventScroll: true });
  }

  /** The top bar during an import: the views to go to, and the button that hides the amounts. */
  function renderImportTop() {
    var key = String(model.hideAmounts);
    if (importTop === key) return;
    importTop = key;
    var focused = elTools.contains(document.activeElement);
    var hide = hideButton();
    elTools.replaceChildren(hide);
    renderViews(null);
    if (focused) hide.focus();
  }

  function renderView() {
    var heat = model.view === 'heatmap';
    visuals.render(model);
    renderTop();
    renderViews(model.view);
    renderFooter();
    // The Heatmap view hides every portfolio section (and drops the chart, which is then not needed).
    [elStatus, elWarnings, elHoldings, elChartSection, elIndices].forEach(function (el) { el.classList.toggle('hidden', heat); });
    elHeatmap.classList.toggle('hidden', !heat);
    if (heat) {
      renderHeatmap();
      return;
    }
    unmountHeatmap();
    renderStatus();
    renderHoldings();
    renderIndices();
    renderChartVisibility();
  }

  // ---------- heatmap (TradingView widget) ----------

  var WIDGET_SCRIPTS = {
    stock: 'https://s3.tradingview.com/external-embedding/embed-widget-stock-heatmap.js',
    crypto: 'https://s3.tradingview.com/external-embedding/embed-widget-crypto-coins-heatmap.js',
  };

  function unmountHeatmap() {
    if (!heatmapMounted && elHeatmapBox.childNodes.length === 0) return;
    elHeatmapBox.replaceChildren();
    elHeatmapControls.replaceChildren();
    heatmapMounted = null;
    heatmapFrameLoaded = false;
  }

  /**
   * Creates the TradingView widget: a container div, the widget div, and the loader <script> whose text content is
   * the JSON config (that is how the loader reads it). Done only when the Heatmap view is shown and when the source
   * changes; periodic state updates leave the widget alone. The panel's theme is fixed and dark, so the widget is too.
   */
  function mountHeatmap(hm) {
    var key = hm.widget + '|' + hm.source;
    if (heatmapMounted && heatmapMounted.key === key) return;
    elHeatmapBox.replaceChildren();
    heatmapFrameLoaded = false;
    heatmapMounted = { key: key, source: hm.source };

    var config = {};
    Object.keys(hm.config).forEach(function (k) { config[k] = hm.config[k]; });
    config.colorTheme = 'dark';

    var container = h('div', { class: 'tradingview-widget-container' }, h('div', { class: 'tradingview-widget-container__widget' }));
    var script = document.createElement('script');
    script.type = 'text/javascript';
    script.async = true;
    script.src = WIDGET_SCRIPTS[hm.widget] || WIDGET_SCRIPTS.stock;
    script.textContent = JSON.stringify(config);
    script.addEventListener('error', function () {
      reportError('TradingView widget script failed to load');
      elHeatmapBox.appendChild(h('div', { class: 'status-msg', text: 'The heatmap could not be loaded (no network, or TradingView is blocked).' }));
      reportDiag();
    });
    container.appendChild(script);
    elHeatmapBox.appendChild(container);
    reportDiag();
  }

  // The widget creates its iframe a moment after the script runs: watch for it to report its load.
  new MutationObserver(function () {
    var frame = elHeatmapBox.querySelector('iframe');
    if (frame && !frame.dataset.watched) {
      frame.dataset.watched = '1';
      frame.addEventListener('load', function () {
        heatmapFrameLoaded = true;
        reportDiag();
      });
    }
    reportDiag();
  }).observe(elHeatmapBox, { childList: true, subtree: true });

  function renderHeatmap() {
    var hm = model.heatmap;
    if (!hm) return;
    elHeatmapControls.replaceChildren(
      segmented('Heatmap source', hm.options, hm.source, function (v) { vscode.postMessage({ type: 'setHeatmapSource', source: v }); }, 'heatmap-toggle'),
    );
    mountHeatmap(hm);
  }

  // ---------- chart ----------

  /** A theme colour or font from panel.css. */
  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name);
    v = v ? v.trim() : '';
    return v || fallback;
  }

  /** Normalises any CSS colour to rgba(...) with the given alpha (via a 1x1 canvas). */
  function withAlpha(color, alpha) {
    try {
      var c = document.createElement('canvas');
      c.width = c.height = 1;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      var d = ctx.getImageData(0, 0, 1, 1).data;
      return 'rgba(' + d[0] + ', ' + d[1] + ', ' + d[2] + ', ' + alpha + ')';
    } catch (e) {
      return color;
    }
  }

  /** The dimension line needs this much chart, in CSS pixels; a narrower or shorter chart keeps the room for the plot. */
  var DIMENSION_MIN_WIDTH = 440;
  var DIMENSION_MIN_HEIGHT = 180;
  /** Gap between break-even and the last value below which the arrowheads would run into each other. */
  var ARROWS_MIN_GAP = 18;
  /** The invested amount counts as unchanged while it varies by less than this share of itself. */
  var STEADY_BASELINE = 0.005;

  function strokePath(ctx, color, points) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    points.forEach(function (p, i) {
      if (i === 0) ctx.moveTo(p[0], p[1]);
      else ctx.lineTo(p[0], p[1]);
    });
    ctx.stroke();
  }

  /**
   * Chart.js plugin drawing the blueprint annotations: a name for the break-even line, and a dimension line right of the
   * plot measuring from break-even to the last value, labelled with the P/L.
   */
  function annotationPlugin(m, baseline, style) {
    var pnl = m.pnl;
    var percentFont = '600 12px ' + style.font;
    var amountFont = '400 11px ' + style.font;
    var room = false;

    function breakEvenName() {
      if (m.axis.kind === 'percent') return 'Break-even';
      // The amount invested moves for two reasons. On 1D a portfolio with both rupee and dollar holdings drifts a little
      // with the exchange rate: the latest amount still names the line. When something was bought inside the range the
      // line has a step, no single figure is right, and it is named without one.
      var latest = baseline[baseline.length - 1];
      var spread = Math.max.apply(null, baseline) - Math.min.apply(null, baseline);
      var steady = spread === 0 || spread < Math.abs(latest) * STEADY_BASELINE;
      return steady ? 'Invested ' + style.money(latest) : 'Invested';
    }

    var name = breakEvenName();

    /** Labels the break-even line at its left end, on the side the plotted line leaves free. */
    function drawBreakEvenName(c) {
      var ctx = c.ctx;
      var area = c.chartArea;
      var x = c.scales.x;
      var y = c.scales.y;
      ctx.font = amountFont;
      var width = ctx.measureText(name).width;
      if (width + 12 > area.right - area.left) return;
      var yBase = y.getPixelForValue(baseline[0]);
      var free = { above: true, below: true };
      // Walk the line under the label a few pixels at a time: it can cross the label between two data points.
      var n = m.values.length;
      var step = n > 1 ? (x.getPixelForValue(n - 1) - x.getPixelForValue(0)) / (n - 1) : 0;
      for (var at = 0; step > 0 && at <= width + 12 && at / step <= n - 1; at += 4) {
        var i = Math.min(n - 2, Math.floor(at / step));
        var from = y.getPixelForValue(m.values[i]);
        var py = from + (y.getPixelForValue(m.values[i + 1]) - from) * (at / step - i);
        if (py > yBase - 20 && py < yBase - 2) free.above = false;
        if (py < yBase + 22 && py > yBase + 2) free.below = false;
      }
      var below = yBase + 16;
      var above = yBase - 7;
      var baselineY = free.below && below <= area.bottom - 2 ? below : free.above && above >= area.top + 10 ? above : null;
      if (baselineY === null) return;
      ctx.fillStyle = style.sub;
      ctx.textAlign = 'left';
      ctx.fillText(name, area.left + 6, baselineY);
    }

    function drawDimension(c) {
      var ctx = c.ctx;
      var area = c.chartArea;
      var y = c.scales.y;
      var last = m.values.length - 1;
      var yValue = y.getPixelForValue(m.values[last]);
      var yBase = y.getPixelForValue(baseline[last]);
      var at = area.right + 18;
      ctx.lineWidth = 1;
      strokePath(ctx, style.sub, [[area.right + 7, yValue], [area.right + 24, yValue]]);
      strokePath(ctx, style.sub, [[area.right, yBase], [area.right + 24, yBase]]);
      strokePath(ctx, style.ink, [[at, yValue], [at, yBase]]);
      if (Math.abs(yBase - yValue) >= ARROWS_MIN_GAP) {
        var into = yValue < yBase ? 8 : -8;
        strokePath(ctx, style.ink, [[at - 4, yValue + into], [at, yValue], [at + 4, yValue + into]]);
        strokePath(ctx, style.ink, [[at - 4, yBase - into], [at, yBase], [at + 4, yBase - into]]);
      }
      var middle = Math.min(area.bottom - 16, Math.max(area.top + 14, (yValue + yBase) / 2));
      ctx.textAlign = 'left';
      ctx.fillStyle = style.ink;
      ctx.font = percentFont;
      ctx.fillText(pnl.percent, area.right + 28, pnl.amount ? middle - 2 : middle + 4);
      if (pnl.amount) {
        ctx.fillStyle = style.sub;
        ctx.font = amountFont;
        ctx.fillText(pnl.amount, area.right + 28, middle + 14);
      }
    }

    return {
      id: 'stonksAnnotations',
      // Runs on every layout (also after a resize): reserve the space right of the plot only while there is enough.
      beforeLayout: function (c) {
        room = !!pnl && m.values.length > 1 && c.width >= DIMENSION_MIN_WIDTH && c.height >= DIMENSION_MIN_HEIGHT;
        var right = 6;
        if (room) {
          c.ctx.save();
          c.ctx.font = percentFont;
          var width = c.ctx.measureText(pnl.percent).width;
          c.ctx.font = amountFont;
          if (pnl.amount) width = Math.max(width, c.ctx.measureText(pnl.amount).width);
          c.ctx.restore();
          right = Math.ceil(width) + 32;
        }
        c.options.layout.padding.right = right;
      },
      afterDatasetsDraw: function (c) {
        c.ctx.save();
        c.ctx.textBaseline = 'alphabetic';
        drawBreakEvenName(c);
        if (room) drawDimension(c);
        c.ctx.restore();
      },
    };
  }

  var chartFontsRequested = false;

  /**
   * The canvas does not repaint when a web font arrives, and Chart.js keeps the label widths it measured with the
   * fallback font, so build the chart anew when the chart's fonts are ready. Asked for once per page: a chart built
   * later is either replaced by that same rebuild or already has the fonts.
   */
  function rebuildWhenFontsLoad(font) {
    if (chartFontsRequested || !document.fonts || !document.fonts.load) return;
    chartFontsRequested = true;
    // The sample text decides which subset files load: the rupee sign is in latin-ext.
    var needed = [['400 11px ' + font, '\u20b90'], ['600 12px ' + font, '0']];
    if (needed.every(function (f) { return document.fonts.check(f[0], f[1]); })) return;
    Promise.all(needed.map(function (f) { return document.fonts.load(f[0], f[1]); })).then(
      function () { if (chart) renderChart(); },
      function () { /* the fallback font stays */ },
    );
  }

  function destroyChart() {
    if (chart) {
      chart.destroy();
      chart = null;
    }
  }

  function renderRangeSelector() {
    elRange.replaceChildren(
      segmented(
        'Chart range',
        [{ value: '1D', label: '1D', title: 'Last 24 hours' }, { value: '15D', label: '15D', title: 'Last 15 days' }, { value: '30D', label: '30D', title: 'Last 30 days' }],
        model.chartRange,
        function (r) { vscode.postMessage({ type: 'setRange', range: r }); },
        'range-toggle',
      ),
    );
    // Until the chart for this range arrives, name the range in the heading.
    if (!chartModel || chartModel.range !== model.chartRange) chartTitle.textContent = (RANGE_WORDS[model.chartRange] || '30-day') + ' chart';
  }

  function renderChartVisibility() {
    var showSection = model && !model.empty;
    if (showSection) renderRangeSelector();
    elChartSection.classList.toggle('hidden', !showSection);
    if (showSection && !chart && chartModel === undefined) setChartMessage('Loading chart...');
  }

  function setChartMessage(text) {
    chartMsg.textContent = text || '';
    chartMsg.classList.toggle('hidden', !text);
    chartCanvas.classList.toggle('hidden', !!text);
  }

  function renderChart() {
    destroyChart();
    chartErrors.textContent = '';
    if (chartModel === undefined || chartModel === null) {
      chartTitle.textContent = (RANGE_WORDS[(model && model.chartRange) || '30D'] || '30-day') + ' chart';
      setChartMessage('Loading chart...');
      return;
    }
    var m = chartModel;
    chartTitle.textContent = m.title;
    if (m.errors && m.errors.length > 0) chartErrors.textContent = '⚠ ' + m.errors.join(' · ');
    if (m.message || m.values.length === 0) {
      setChartMessage(m.message || 'No price history available.');
      return;
    }
    if (typeof Chart === 'undefined') {
      setChartMessage('Chart library failed to load.');
      return;
    }
    setChartMessage('');

    // The line and its fill are green where the plot is at or above its break-even line (0% in percent mode, the amount
    // invested in value mode) and red below it, so a chart that ends lower than it began is still green where it was in profit.
    var gainColor = cssVar('--gain', '#5bd6a0');
    var lossColor = cssVar('--loss', '#ff8f7d');
    var inkColor = cssVar('--ink', '#eaf2ff');
    var textColor = cssVar('--sub', '#a3bbdc');
    var gridColor = cssVar('--hair', '#1d3d66');
    var ruleColor = cssVar('--rule', '#4a6c9b');
    var groundColor = cssVar('--ground', '#0b2648');
    var font = cssVar('--font-mono', 'monospace');

    var fmtCompact;
    var locale = m.axis.locale || 'en-US';
    if (m.axis.kind === 'money') {
      try {
        fmtCompact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 2 });
      } catch (e) {
        locale = 'en-US';
        fmtCompact = new Intl.NumberFormat(locale);
      }
    }
    function tick(v) {
      if (m.axis.kind === 'percent') return (v > 0 ? '+' : '') + Number(v.toFixed(2)) + '%';
      return (m.axis.symbol || '') + fmtCompact.format(v);
    }
    /** An amount short enough for a label: no decimals from 1,000 up, two below, three significant digits under 1. */
    function money(v) {
      var size = Math.abs(v);
      var digits = size >= 999.995 ? 0 : size >= 1 || size === 0 ? 2 : Math.min(10, 2 - Math.floor(Math.log10(size)));
      var fmt = new Intl.NumberFormat(locale, { minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits });
      return (m.axis.symbol || '') + fmt.format(v);
    }

    var baseline = m.baseline && m.baseline.length === m.values.length ? m.baseline : m.values.map(function () { return 0; });
    var runs = m.runs && m.runs.length > 0 ? m.runs : [{ from: 0, to: Math.max(0, m.values.length - 1), gain: true }];

    /**
     * A horizontal gradient with a hard stop at every crossing of the baseline. Scriptable, so it is rebuilt on each
     * draw: pixel positions are only known once the chart has been laid out.
     */
    function lineGradient(context) {
      var c = context.chart;
      var n = m.values.length;
      var x = c.scales && c.scales.x;
      if (!c.chartArea || !x || n < 2) return runs[0].gain ? gainColor : lossColor;
      var x0 = x.getPixelForValue(0);
      var x1 = x.getPixelForValue(n - 1);
      if (!(x1 > x0)) return runs[0].gain ? gainColor : lossColor;
      var g = c.ctx.createLinearGradient(x0, 0, x1, 0);
      runs.forEach(function (r) {
        var color = r.gain ? gainColor : lossColor;
        g.addColorStop(Math.min(1, Math.max(0, r.from / (n - 1))), color);
        g.addColorStop(Math.min(1, Math.max(0, r.to / (n - 1))), color);
      });
      return g;
    }
    function pointColor(context) {
      var i = context.dataIndex;
      return m.values[i] >= baseline[i] ? gainColor : lossColor;
    }
    /** A dot marks the last value (and both points of a chart too short to read as a line). */
    function pointRadius(context) {
      if (m.values.length <= 2) return 3.5;
      return context.dataIndex === m.values.length - 1 ? 4.5 : 0;
    }

    chart = new Chart(chartCanvas, {
      type: 'line',
      plugins: [annotationPlugin(m, baseline, { font: font, ink: inkColor, sub: textColor, money: money })],
      data: {
        labels: m.labels,
        datasets: [
          {
            data: m.values,
            borderColor: lineGradient,
            // Fill between the line and the baseline (not down to the axis), per side of it.
            backgroundColor: withAlpha(gainColor, 0.22),
            fill: { target: 1, above: withAlpha(gainColor, 0.22), below: withAlpha(lossColor, 0.22) },
            borderWidth: 2,
            tension: 0.25,
            pointRadius: pointRadius,
            pointHoverRadius: 5,
            pointBackgroundColor: pointColor,
            pointBorderColor: groundColor,
            pointBorderWidth: 2,
            pointHoverBorderColor: inkColor,
            pointHoverBackgroundColor: pointColor,
          },
          {
            // Break-even: 0% in percent mode, the invested amount in value mode. Drawn dashed, left out of tooltips.
            data: baseline,
            borderColor: textColor,
            borderWidth: 1.5,
            borderDash: [6, 4],
            fill: false,
            tension: 0,
            pointRadius: 0,
            pointHoverRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 6, right: 6 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: groundColor,
            titleColor: inkColor,
            bodyColor: inkColor,
            borderColor: ruleColor,
            borderWidth: 1,
            cornerRadius: 0,
            titleFont: { family: font, size: 12, weight: '600' },
            bodyFont: { family: font, size: 12 },
            displayColors: false,
            // The break-even dataset is only a reference line; the index-mode tooltip would otherwise list it too.
            filter: function (item) { return item.datasetIndex === 0; },
            callbacks: {
              title: function (items) { return m.tooltipTitles[items[0].dataIndex]; },
              label: function (item) { return m.tooltips[item.dataIndex]; },
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: textColor, font: { family: font, size: 11 }, maxTicksLimit: 8, maxRotation: 0, autoSkipPadding: 13 }, border: { display: false } },
          y: { grid: { color: gridColor }, border: { display: false }, ticks: { color: textColor, font: { family: font, size: 11 }, callback: tick, maxTicksLimit: 6 } },
        },
      },
    });
    rebuildWhenFontsLoad(font);
  }

  // ---------- import ----------

  /** Shows the import screen, or the portfolio again when `m` is null. */
  function showImport(m) {
    var was = !!importer.step();
    var focused = document.activeElement;
    var hadFocus = was && (focused === document.body || importer.el.contains(focused) || elTop.contains(focused));
    importer.render(m);
    app.classList.toggle('importing', !!m);
    if (!model || was === !!m) return;
    importTop = '';
    render();
    if (m) return;
    renderChart();
    // The import screen is long, and what has just been imported is at the top.
    window.scrollTo(0, 0);
    var button = elTools.querySelector('.import-btn') || elViews.querySelector('.seg-btn.on'); // the Heatmap view has no toolbar
    if (hadFocus && button && document.hasFocus()) button.focus({ preventScroll: true });
  }

  // ---------- wiring ----------

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'state') {
      model = msg.model;
      render();
      reportDiag();
    } else if (msg.type === 'history') {
      chartModel = msg.chart;
      if (!importer.step()) renderChart(); // else once the import is over: there is no room to draw in now
      reportDiag();
    } else if (msg.type === 'import') {
      showImport(msg.model);
      reportDiag();
    }
  });

  vscode.postMessage({ type: 'ready' });
  reportDiag();
})();
