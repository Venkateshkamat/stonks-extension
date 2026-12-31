/* The import screen, which takes the place of the page below the top bar while holdings are imported from a broker file.
 *
 * A dumb renderer of ImportModel (src/panel/importModel.ts): what is chosen and allowed is decided in the extension. A
 * screen is built once and then only updated, so that ticking one of 500 rows, a refresh of the quotes or a late answer
 * never rebuilds the table, moves the focus or changes what the user is typing.
 *
 * Loaded before panel.js, which passes in its element helpers and calls create(). */
(function () {
  'use strict';

  /** Up to this many rows that are left out are listed without a click. */
  var OPEN_LIST = 5;

  function create(o) {
    var h = o.h;
    var el = h('div', { class: 'import' });
    /** The model of the screen on the page, and what to do when a newer model of the same screen arrives. */
    var shown = null;
    var updates = [];
    var elLeave;
    var heading;
    var table = null;
    /** The radio buttons of the review, with what belongs to each. */
    var choices = [];
    /** What had the focus before the question whether to discard the import. */
    var beforeLeave = null;
    /** Gets the focus once the panel has it: taking it while the user is in an editor would pull them out of there. */
    var waiting = null;

    function send(action, more) {
      o.post({ type: 'import', import: Object.assign({ action: action }, more) });
    }

    function onUpdate(update) {
      updates.push(update);
    }

    function focus(node) {
      waiting = null;
      if (document.hasFocus()) node.focus();
      else waiting = node;
    }
    window.addEventListener('focus', function () {
      if (waiting && el.contains(waiting) && document.activeElement === document.body) waiting.focus();
      waiting = null;
    });

    function on(node, type, listener) {
      node.addEventListener(type, listener);
      return node;
    }

    // ---------- parts ----------

    /** h() with its children in a list. */
    function box(tag, props, kids) {
      return h.apply(null, [tag, props].concat(kids));
    }

    function button(text, action, primary) {
      return h('button', { class: primary ? 'btn' : 'btn quiet', type: 'button', 'data-key': action, text: text, onclick: function () { if (action === 'keep' || !isSaving()) send(action); } });
    }

    function isSaving() {
      return !!(shown && shown.review && shown.review.saving);
    }

    /**
     * Makes a checkbox, radio or button look and act disabled while the import is saved. Not the disabled property: the
     * control would lose the focus.
     */
    function lockWhileSaving(node) {
      // Stops a checkbox or radio from changing at all, with the pointer or the keyboard.
      on(node, 'click', function (e) { if (isSaving() && e) e.preventDefault(); });
      onUpdate(function (m) { node.setAttribute('aria-disabled', String(!!m.review.saving)); });
      return node;
    }

    /** A line that is only there while it has a text, and that screen readers read out when it changes. */
    function line(className, role, text, id) {
      var node = h('div', { class: className, role: role, id: id });
      onUpdate(function (m) {
        var next = text(m) || '';
        if (node.textContent !== next) node.textContent = next;
        node.classList.toggle('hidden', !next);
      });
      return node;
    }

    function errorLine() {
      return line('import-error', 'status', function (m) { return m.error; }, 'import-error');
    }

    /** The first sheet of a step: its title, what it is about, and then `kids`. */
    function head(m, kids) {
      heading = h('h2', { id: 'import-title', tabindex: '-1', 'aria-describedby': 'import-error import-intro', text: m.title });
      return box('section', { class: 'sheet', 'aria-labelledby': 'import-title' }, [h('div', null, heading, h('p', { class: 'import-intro', id: 'import-intro', text: m.intro }))].concat(kids));
    }

    function actions(kids) {
      return box('div', { class: 'import-actions' }, kids);
    }

    function chooseActions(m) {
      return actions([button(m.choose, 'choose', true), button('Cancel', 'cancel'), line('muted', 'status', function (now) { return now.reading ? 'Reading the file...' : ''; })]);
    }

    function headCells(columns) {
      return columns.map(function (c) { return h('th', { scope: 'col', class: c.align === 'right' ? 'right' : undefined, text: c.label }); });
    }

    function bodyCells(columns, cells) {
      return cells.map(function (c, i) {
        var cls = columns[i].align === 'right' ? 'right' : columns[i].label === 'Account' ? 'import-account' : undefined;
        return h('td', { class: cls }, o.cell(c));
      });
    }

    function select(key, options, value, onChange) {
      var node = h('select', { id: 'import-' + key, 'data-key': key });
      options.forEach(function (option) {
        node.appendChild(h('option', { value: String(option.value), selected: option.value === value ? '' : undefined, text: option.label }));
      });
      return on(node, 'change', function () { onChange(node.value); });
    }

    function field(key, label, control, hint) {
      return h('div', { class: 'import-field' }, h('label', { for: 'import-' + key, text: label }), control, hint);
    }

    /** A table that may not fit: it can be reached with the keyboard, which then scrolls it. */
    function scrollable(className, key, label, content) {
      return h('div', { class: className, role: 'region', tabindex: '0', 'aria-label': label, 'data-key': key }, content);
    }

    // ---------- steps ----------

    function buildStart(m) {
      var brokers = m.brokers.map(function (b) {
        return h(
          'li',
          null,
          h('div', { class: 'import-broker' }, h('strong', { text: b.name }), h('span', { class: 'import-type', text: b.fileType })),
          h('div', { text: b.where }),
          b.caveat ? h('div', { class: 'muted', text: b.caveat }) : null,
        );
      });
      return [
        head(m, [errorLine(), chooseActions(m)]),
        h(
          'section',
          { class: 'sheet', 'aria-labelledby': 'import-brokers' },
          h('h2', { id: 'import-brokers', text: 'Where to find the file' }),
          box('ul', { class: 'import-brokers' }, brokers),
          h('p', { class: 'import-intro', text: 'Files of other brokers work too if they have a symbol or ISIN, a quantity, and a purchase price or total cost. You will be asked which column is which.' }),
        ),
      ];
    }

    function buildUnsupported(m) {
      return [head(m, [chooseActions(m)])];
    }

    function buildColumns(m) {
      var c = m.columns;
      var fields = [];
      if (c.sheets) fields.push(field('sheet', 'Worksheet', select('sheet', c.sheets.options, c.sheets.value, function (v) { send('sheet', { sheet: Number(v) }); })));
      if (c.headerRow) fields.push(field('headerRow', 'Row with the column titles', select('headerRow', c.headerRow.options, c.headerRow.value, function (v) { send('headerRow', { row: Number(v) }); })));
      var titles = [{ value: '', label: 'Not chosen' }].concat(c.titles);
      c.fields.forEach(function (f) {
        fields.push(field(f.field, f.label, select(f.field, titles, f.value === undefined ? '' : f.value, function (v) { send('column', { field: f.field, column: v === '' ? undefined : Number(v) }); })));
      });
      var hint = h('div', { class: 'import-hint', id: 'import-market-hint' });
      var market = select('market', c.market.options, c.market.value, function (v) { send('market', { market: v }); });
      market.setAttribute('aria-describedby', 'import-market-hint');
      fields.push(field('market', 'Market', market, hint));
      var broker = h('input', { type: 'text', id: 'import-broker', 'data-key': 'broker', maxlength: '40', autocomplete: 'off', spellcheck: 'false', value: c.broker, 'aria-describedby': 'import-broker-hint' });
      on(broker, 'input', function () { send('broker', { text: broker.value }); });
      fields.push(field('broker', 'Name of your broker', broker, h('div', { class: 'import-hint', id: 'import-broker-hint', text: 'Kept with the holdings, so that a later import can replace them.' })));

      var preview = h('table');
      var next = button('Continue', 'continue', true);
      next.setAttribute('aria-describedby', 'import-problem');
      onUpdate(function (now) {
        var p = now.columns.preview;
        hint.textContent = now.columns.market.hint;
        preview.replaceChildren(
          h('caption', { text: p.caption }),
          h('thead', null, box('tr', null, headCells(p.columns))),
          box('tbody', null, p.columns.length === 0 ? [] : p.rows.map(function (cells) { return box('tr', null, bodyCells(p.columns, cells)); })),
        );
        next.disabled = !!now.columns.problem;
      });
      return [
        head(m, [
          box('div', { class: 'import-form' }, fields),
          scrollable('table-wrap', 'preview', 'First rows of the file', preview),
          errorLine(),
          actions([next, button('Cancel', 'cancel'), line('muted', 'status', function (now) { return now.columns.problem; }, 'import-problem')]),
        ]),
      ];
    }

    function buildChecking(m) {
      var bar = h('progress', { 'aria-labelledby': 'import-title', max: '1', value: '0' });
      var text = h('div', { class: 'import-count' });
      // Not every symbol is read out, only the start and each quarter.
      var spoken = h('div', { class: 'visually-hidden', role: 'status' });
      var said = '';
      onUpdate(function (now) {
        var p = now.progress;
        var total = Math.max(1, p.total);
        bar.setAttribute('max', String(total));
        bar.setAttribute('value', String(p.done));
        bar.setAttribute('aria-valuetext', p.text);
        text.textContent = p.text;
        // The total is only known for good once the check has started: the same symbol is looked up once.
        var key = total + ':' + Math.floor((4 * p.done) / total);
        if (key !== said) spoken.textContent = p.text;
        said = key;
      });
      return [head(m, [bar, text, spoken, actions([button('Cancel', 'cancel')])])];
    }

    function buildReview(m) {
      var r = m.review;
      var kids = [];
      if (r.notes.length > 0) kids.push(box('ul', { class: 'import-notes' }, r.notes.map(function (n) { return h('li', { text: n }); })));
      if (r.attention.length > 0) {
        var again = r.checkAgain ? button('Check again', 'checkAgain') : null;
        if (again) onUpdate(function (now) { again.setAttribute('aria-disabled', String(!!now.review.saving)); });
        kids.push(h('div', { class: 'import-attention' }, box('ul', null, r.attention.map(function (a) { return h('li', { text: a }); })), again));
      }
      if (r.rows.length > 0) kids.push(rowsTable(r));
      else kids.push(errorLine()); // else it is next to the Import button, which is not there
      if (m.choose) kids.push(chooseActions(m));
      var sheets = [head(m, kids)];
      if (r.leftOut.length > 0) sheets.push(leftOut(r.leftOut));
      if (r.rows.length > 0) sheets.push(finish());
      return sheets;
    }

    function rowsTable(r) {
      var ticks = [];
      var all = h('input', { type: 'checkbox', 'data-key': 'all', 'aria-label': 'Select all holdings' });
      function showAll() {
        var ticked = ticks.filter(function (t) { return t.checked; }).length;
        all.checked = ticked === ticks.length;
        all.indeterminate = ticked > 0 && ticked < ticks.length;
      }
      on(all, 'change', function () {
        if (isSaving()) return showTicks(shown);
        ticks.forEach(function (t) { t.checked = all.checked; });
        send('allRows', { on: all.checked });
      });
      lockWhileSaving(all);
      /** The ticks as the extension has them, so that the screen and what is imported can never differ. */
      function showTicks(m) {
        m.review.rows.forEach(function (item, i) { ticks[i].checked = item.ticked; });
        showAll();
      }
      var tbody = h('tbody');
      r.rows.forEach(function (item) {
        var hintId = 'import-hint-' + item.row;
        var hasHints = item.hints.length > 0;
        var tick = h('input', { type: 'checkbox', 'data-key': 'row-' + item.row, 'aria-label': 'Import ' + item.label, 'aria-describedby': hasHints ? hintId : undefined });
        on(tick, 'change', function () {
          if (isSaving()) return showTicks(shown);
          showAll();
          send('row', { row: item.row, on: tick.checked });
        });
        lockWhileSaving(tick);
        ticks.push(tick);
        var symbol = h(
          'td',
          { class: 'symbol' },
          o.cell(item.cells[0]),
          item.name ? h('div', { class: 'import-name', text: item.name }) : null,
          item.yahoo ? h('div', { class: 'import-name muted', text: item.yahoo }) : null,
        );
        tbody.appendChild(box('tr', { class: hasHints ? 'has-error' : undefined }, [h('td', { class: 'import-tick' }, h('label', null, tick)), symbol].concat(bodyCells(r.columns, item.cells).slice(1))));
        if (hasHints) tbody.appendChild(h('tr', { class: 'error-row' }, h('td'), h('td', { id: hintId, colspan: String(r.columns.length) }, h('div', { class: 'import-row-hint', text: item.hints.join(' ') }))));
      });
      onUpdate(showTicks);
      var headRow = box('tr', null, [h('th', { scope: 'col', class: 'import-tick' }, h('label', null, all))].concat(headCells(r.columns)));
      table = scrollable('table-wrap import-rows', 'table', 'Holdings to import', h('table', null, h('thead', null, headRow), tbody));
      return table;
    }

    function leftOut(items) {
      var rows = box('ul', { class: 'import-left' }, items.map(function (item) {
        return h('li', null, h('strong', { text: item.label }), item.account ? h('span', { class: 'muted', text: item.account }) : null, h('span', { text: item.reason }));
      }));
      return h(
        'section',
        { class: 'sheet', 'aria-labelledby': 'import-left' },
        h('h2', { id: 'import-left', text: 'Left out (' + items.length + ')' }),
        items.length > OPEN_LIST ? h('details', null, h('summary', { 'data-key': 'left', text: 'Show the list' }), rows) : rows,
      );
    }

    /** What happens to the holdings that are there already, and the button that does it all. */
    function finish() {
      var modes = h('fieldset', { class: 'import-modes' });
      var drawn = '';
      // What becomes of the old holdings changes as rows are ticked, far from the eye and ear: it is read out.
      var spoken = h('div', { class: 'import-spoken visually-hidden', role: 'status' });
      var said = null;
      onUpdate(function (m) {
        // Drawn again only when the choices are different. What follows the ticks is updated where it stands.
        var key = JSON.stringify(m.review.modes.map(function (c) { return [c.value, c.label, c.hints, c.warning, c.gone === undefined, c.twice === undefined]; }));
        if (key !== drawn) {
          drawn = key;
          var kept = keyOf(document.activeElement);
          choices = m.review.modes.map(modeChoice);
          modes.replaceChildren.apply(modes, [h('legend', { text: 'Holdings you already have' })].concat(choices.map(function (c) { return c.el; })));
          modes.classList.toggle('hidden', m.review.modes.length === 0);
          if (kept && kept.indexOf('mode-') === 0) refocus(kept);
        }
        var now = '';
        m.review.modes.forEach(function (choice, i) {
          var c = choices[i];
          c.radio.checked = choice.value === m.review.mode;
          c.radio.setAttribute('aria-disabled', String(!!m.review.saving));
          if (c.gone) c.gone.textContent = choice.gone;
          if (c.twice) c.twice.textContent = choice.twice;
          if (c.radio.checked) now = [choice.gone, choice.twice].filter(Boolean).join(' ');
        });
        // Not for a screen that has just appeared, which is read from its title.
        if (said !== null && now !== said) spoken.textContent = now;
        said = now;
      });
      var go = h('button', { class: 'btn large', type: 'button', 'data-key': 'import', 'aria-describedby': 'import-selected' });
      on(go, 'click', function () {
        if (!shown.review.saving) send('import', { rev: shown.rev });
      });
      var cancel = button('Cancel', 'cancel');
      onUpdate(function (m) {
        cancel.setAttribute('aria-disabled', String(!!m.review.saving));
        if (go.textContent !== m.review.button) go.textContent = m.review.button;
        go.disabled = !m.review.canImport;
        // Not really disabled while it saves: it would lose the focus.
        go.setAttribute('aria-disabled', String(!m.review.canImport || m.review.saving));
      });
      return h(
        'section',
        { class: 'sheet', 'aria-label': 'Import' },
        modes,
        line('import-notice', 'status', function (m) { return m.review.notice; }),
        errorLine(),
        actions([go, cancel, line('muted', 'status', function (m) { return m.review.selected; }, 'import-selected')]),
        spoken,
      );
    }

    function warn(text) {
      return h('div', { class: 'import-hint warn', text: text });
    }

    function modeChoice(choice) {
      var id = 'import-mode-' + choice.value;
      var c = {};
      var hints = choice.hints.map(function (text) { return h('div', { class: 'import-hint', text: text }); });
      // What is deleted or doubled. Two of the sentences follow the ticks, and are empty while there is nothing to say.
      // The accounts first: what follows the ticks then speaks of what they have not.
      if (choice.warning) hints.push(warn(choice.warning));
      if (choice.gone !== undefined) hints.push((c.gone = warn()));
      if (choice.twice !== undefined) hints.push((c.twice = warn()));
      if (c.gone) c.gone.className += ' import-note';
      if (c.twice) c.twice.className += ' import-note';
      var radio = h('input', { type: 'radio', name: 'import-mode', id: id, value: choice.value, 'data-key': 'mode-' + choice.value, 'aria-describedby': hints.length > 0 ? id + '-hint' : undefined });
      on(radio, 'click', function (e) { if (isSaving() && e) e.preventDefault(); });
      on(radio, 'change', function () {
        if (!isSaving()) return send('mode', { mode: choice.value });
        choices.forEach(function (other, i) { other.radio.checked = shown.review.modes[i].value === shown.review.mode; });
      });
      c.radio = radio;
      c.el = h('div', { class: 'import-mode' }, radio, h('div', null, h('label', { for: id, text: choice.label }), box('div', { id: id + '-hint' }, hints)));
      return c;
    }

    // ---------- the screen ----------

    var STEPS = { start: buildStart, unsupported: buildUnsupported, columns: buildColumns, checking: buildChecking, review: buildReview };

    function keyOf(node) {
      return node && el.contains(node) ? node.getAttribute('data-key') : null;
    }

    function refocus(key) {
      (el.querySelector('[data-key="' + key + '"]') || heading).focus({ preventScroll: true });
    }

    /** Builds the screen and returns where the focus goes once the screen is filled in. */
    function build(m) {
      var isNew = !shown || shown.visit !== m.visit;
      var kept = isNew ? null : keyOf(document.activeElement);
      var scrolled = !isNew && table ? table.scrollTop : 0;
      updates = [];
      table = null;
      elLeave = h('div', { class: 'import-leave hidden', role: 'group', 'aria-label': 'Discard this import?' });
      el.replaceChildren.apply(el, [elLeave].concat(STEPS[m.step](m)));
      if (table) table.scrollTop = scrolled;
      if (isNew) return function () { focus(heading); };
      return kept ? function () { refocus(kept); } : null;
    }

    /** The question whether the import can be given up, above everything else. */
    function showLeave(asked) {
      if (asked === elLeave.childNodes.length > 0) return;
      elLeave.classList.toggle('hidden', !asked);
      if (!asked) {
        elLeave.replaceChildren();
        // It can be a view tab in the top bar, or gone because the screen was built anew meanwhile.
        focus(beforeLeave && beforeLeave !== document.body && beforeLeave.isConnected !== false ? beforeLeave : heading);
        beforeLeave = null;
        return;
      }
      beforeLeave = document.activeElement;
      var keep = button('Keep importing', 'keep', true);
      elLeave.replaceChildren(h('strong', { text: 'Discard this import?' }), h('span', { text: 'Nothing has been saved yet.' }), actions([keep, button('Discard', 'discard')]));
      focus(keep);
    }

    return {
      el: el,
      /** Shows `m`, or nothing when it is null. */
      render: function (m) {
        if (!m) {
          shown = table = beforeLeave = waiting = null;
          updates = [];
          el.replaceChildren();
          return;
        }
        var toFocus = !shown || shown.screen !== m.screen ? build(m) : null;
        shown = m;
        updates.forEach(function (update) { update(m); });
        // Only now: the choices and what the heading is described by are there.
        if (toFocus) toFocus();
        showLeave(m.leaving);
      },
      /** The step on the page, or ''. */
      step: function () { return shown ? shown.step : ''; },
    };
  }

  window.StonksImport = { create: create };
})();
