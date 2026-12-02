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

  var elTop = h('div', { class: 'topbar' });
  var elViews = h('div', { class: 'view-switch' });
  var heatmapMounted = null; // { key, source } of the widget currently mounted
  var heatmapFrameLoaded = false;
  var elHeatmapControls = h('div', { class: 'heatmap-controls' });
  var elHeatmapBox = h('div', { class: 'heatmap-box' });
  var elHeatmap = h(
    'section',
    { class: 'heatmap hidden' },
    elHeatmapControls,
    elHeatmapBox,
    h(
      'div',
      { class: 'heatmap-note' },
      h('a', { href: 'https://www.tradingview.com/', title: 'TradingView', rel: 'noopener noreferrer', text: 'Heatmap by TradingView' }),
      ' · live data, may be delayed',
    ),
  );
  var elStatus = h('div');
  var elWarnings = h('ul', { class: 'warnings' });
  var elHoldings = h('section');
  var elChartSection = h('section');
  var elIndices = h('section');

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
  app.appendChild(elViews);
  app.appendChild(elStatus);
  app.appendChild(elWarnings);
  app.appendChild(elHoldings);
  app.appendChild(elChartSection);
  app.appendChild(elIndices);
  app.appendChild(elHeatmap);

  // ---------- rendering ----------

  function renderTop() {
    var meta = h('div', { class: 'meta' });
    var heat = model.view === 'heatmap';
    var parts = heat ? ['Market heatmaps'] : ['Base currency ' + model.baseCurrency];
    if (!heat) {
      if (model.loading) parts.push('Refreshing...');
      else if (model.updated) parts.push('Updated ' + model.updated);
      if (model.dataSource) parts.push('Data: ' + model.dataSource);
      if (model.fx) parts.push(model.fx);
    }
    parts.forEach(function (p, i) {
      if (i > 0) meta.appendChild(h('span', { class: 'sep', text: '·' }));
      meta.appendChild(document.createTextNode(p));
    });

    var hideLabel = model.hideAmounts ? 'Show amounts' : 'Hide amounts';
    var toolbar = h(
      'div',
      { class: 'toolbar' },
      segmented(
        'Base currency',
        [{ value: 'INR', label: 'INR', title: 'Show totals in Indian rupees' }, { value: 'USD', label: 'USD', title: 'Show totals in US dollars' }],
        model.baseCurrency,
        function (c) { vscode.postMessage({ type: 'setCurrency', currency: c }); },
        'currency-toggle',
      ),
      iconButton(model.hideAmounts ? 'eye' : 'eye-off', hideLabel, function () { act('toggleHide'); }, model.hideAmounts ? 'on' : ''),
      iconButton('refresh', 'Refresh', function () { act('refresh'); }, model.loading ? 'spin' : ''),
      model.extended && model.extended.available ? extendedButton() : null,
      h('button', { class: 'btn', type: 'button', onclick: function () { act('add'); } }, icon('plus'), 'Add holding'),
    );
    toolbar.querySelector('.icon-btn').setAttribute('aria-pressed', model.hideAmounts ? 'true' : 'false');

    elTop.replaceChildren.apply(elTop, [h('div', null, h('h1', { text: 'Stonks' }), meta)].concat(heat ? [] : [toolbar]));
  }

  var VIEW_OPTIONS = [
    { value: 'stocks', label: 'Stocks', title: 'NSE, BSE and US holdings' },
    { value: 'crypto', label: 'Crypto', title: 'Crypto holdings' },
    { value: 'heatmap', label: 'Heatmap', title: 'Market heatmaps by TradingView' },
  ];

  function renderViews() {
    elViews.replaceChildren(
      segmented('View', VIEW_OPTIONS, model.view, function (v) { vscode.postMessage({ type: 'setView', view: v }); }, 'view-toggle'),
    );
  }

  function renderStatus() {
    var kids = [];
    if (model.empty) {
      // no summary on the empty state
    } else if (model.cards.length > 0) {
      var cards = h('div', { class: 'cards' });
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
          h('button', { class: 'btn large', type: 'button', onclick: function () { act('add'); } }, icon('plus'), crypto ? 'Add your first crypto holding' : 'Add your first stock holding'),
        ),
      );
      return;
    }
    var headRow = h('tr');
    model.columns.forEach(function (c) {
      var isExt = c.label === 'Pre/After';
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
    var span = model.columns.length + 1;
    model.rows.forEach(function (r) {
      var tr = h('tr', { class: r.error ? 'has-error' : undefined });
      r.cells.forEach(function (c, i) {
        var col = model.columns[i];
        var cls = [col && col.align === 'right' ? 'right' : '', i === 0 ? 'symbol' : ''].join(' ').trim();
        tr.appendChild(h('td', { class: cls || undefined }, cell(c)));
      });
      tr.appendChild(
        h(
          'td',
          { class: 'actions' },
          pinButton(r.pinKey, r.pinned, r.label),
          iconButton('edit', 'Edit ' + r.label, function () { act('edit', r.id); }),
          iconButton('trash', 'Remove ' + r.label, function () { act('remove', r.id); }, 'danger'),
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
    var heat = model.view === 'heatmap';
    renderTop();
    renderViews();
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

  function themeName() {
    var c = document.body.classList;
    return c.contains('vscode-light') || c.contains('vscode-high-contrast-light') ? 'light' : 'dark';
  }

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
   * or theme changes; periodic state updates leave the widget alone.
   */
  function mountHeatmap(hm) {
    var theme = themeName();
    var key = hm.widget + '|' + hm.source + '|' + theme;
    if (heatmapMounted && heatmapMounted.key === key) return;
    elHeatmapBox.replaceChildren();
    heatmapFrameLoaded = false;
    heatmapMounted = { key: key, source: hm.source };

    var config = {};
    Object.keys(hm.config).forEach(function (k) { config[k] = hm.config[k]; });
    config.colorTheme = theme;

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
    var gainColor = cssVar('--gain', '#3fb950');
    var lossColor = cssVar('--loss', '#f85149');
    var textColor = cssVar('--vscode-descriptionForeground', cssVar('--vscode-foreground', '#999'));
    var gridColor = withAlpha(cssVar('--vscode-foreground', '#888'), 0.12);
    var tipBg = cssVar('--vscode-editorHoverWidget-background', '#252526');
    var tipFg = cssVar('--vscode-editorHoverWidget-foreground', cssVar('--vscode-foreground', '#ccc'));
    var tipBorder = cssVar('--vscode-editorHoverWidget-border', cssVar('--vscode-panel-border', '#454545'));

    var fmtCompact;
    if (m.axis.kind === 'money') {
      try {
        fmtCompact = new Intl.NumberFormat(m.axis.locale || 'en-US', { notation: 'compact', maximumFractionDigits: 2 });
      } catch (e) {
        fmtCompact = new Intl.NumberFormat('en-US');
      }
    }
    function tick(v) {
      if (m.axis.kind === 'percent') return (v > 0 ? '+' : '') + Number(v.toFixed(2)) + '%';
      return (m.axis.symbol || '') + fmtCompact.format(v);
    }

    var baseline = m.baseline && m.baseline.length === m.values.length ? m.baseline : m.values.map(function () { return 0; });
    var runs = m.runs && m.runs.length > 0 ? m.runs : [{ from: 0, to: Math.max(0, m.values.length - 1), gain: true }];
    var baselineColor = withAlpha(cssVar('--vscode-foreground', '#888'), 0.45);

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

    chart = new Chart(chartCanvas, {
      type: 'line',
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
            pointRadius: m.values.length <= 2 ? 3 : 0,
            pointHoverRadius: 4,
            pointBackgroundColor: pointColor,
            pointBorderColor: pointColor,
          },
          {
            // Break-even: 0% in percent mode, the invested amount in value mode. Drawn faint and dashed, left out of tooltips.
            data: baseline,
            borderColor: baselineColor,
            borderWidth: 1,
            borderDash: [4, 4],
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
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: tipBg,
            titleColor: tipFg,
            bodyColor: tipFg,
            borderColor: tipBorder,
            borderWidth: 1,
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
          x: { grid: { display: false }, ticks: { color: textColor, maxTicksLimit: 8, maxRotation: 0 }, border: { color: gridColor } },
          y: { grid: { color: gridColor }, border: { display: false }, ticks: { color: textColor, callback: tick, maxTicksLimit: 6 } },
        },
      },
    });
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
      renderChart();
      reportDiag();
    }
  });

  // Re-apply theme colours to the chart when VS Code switches themes (it swaps classes on <body>).
  new MutationObserver(function () {
    if (chart && chartModel) renderChart();
    if (model && model.view === 'heatmap' && model.heatmap) mountHeatmap(model.heatmap); // re-theme the widget
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  vscode.postMessage({ type: 'ready' });
  reportDiag();
})();
