/* The panel's visuals: the cards on the board, the sparklines in the holdings table and the "Add visual" drawer.
 *
 * A dumb renderer: every figure and title arrives formatted in model.visuals (src/panel/visuals.ts). Charts are inline
 * SVG drawn at the size of their card in CSS pixels, so text keeps its size at every width. A visual that is not in the
 * layout is neither drawn nor computed, and an item that did not change keeps its elements.
 *
 * Loaded before panel.js, which passes in its element helpers and calls create(). Nothing touches the page before that. */
(function () {
  'use strict';

  /** What "Reset to default" restores. Must equal DEFAULT_VISUALS in src/panel/visuals.ts (visualsWebview.test.ts checks it). */
  var DEFAULT_LAYOUT = ['donut', 'pl', 'stats', 'spark'];

  /** Every card body has this height in every state, so nothing jumps when data arrives. Same as .viz-body in visuals.css. */
  var BODY_HEIGHT = 280;
  /** How long a state that still carries a layout the user has already changed is taken for a late one. */
  var LATE_STATE_MS = 10000;
  /** Weeks a calendar has at least; the extension sends about three months. */
  var CALENDAR_WEEKS = 13;
  /** Day change, in %, at which a tile of the holdings map has its full colour. */
  var MAP_FULL_COLOUR = 3;

  // ---------- layout ----------

  /** `layout` with `id` swapped with its neighbour on the board; entries that are not on the board keep their place. */
  function moved(layout, id, by, onBoard) {
    var board = layout.filter(onBoard);
    var other = board[board.indexOf(id) + by];
    if (board.indexOf(id) < 0 || !other) return layout;
    return layout.map(function (x) { return x === id ? other : x === other ? id : x; });
  }

  /** Notes that the user changed `from` into `to`. `older` collects every layout since that a late state may still carry. */
  function changed(wanted, from, to, now) {
    var older = wanted && now - wanted.at < LATE_STATE_MS ? wanted.older.slice() : [];
    older.push(from.join());
    return { layout: to, at: now, older: older };
  }

  /**
   * The layout to show when a state arrives. The user's own changes show at once, so a state posted before the
   * extension had seen all of them must not bring an older layout back. A layout that is not one of the older ones was
   * set elsewhere and wins, and so does any layout once the change is long past (it could not be saved, for example).
   */
  function reconcile(wanted, hostLayout, now) {
    if (!wanted) return { layout: hostLayout, wanted: null };
    var key = hostLayout.join();
    if (key === wanted.layout.join()) return { layout: hostLayout, wanted: wanted };
    if (wanted.older.indexOf(key) >= 0 && now - wanted.at < LATE_STATE_MS) return { layout: wanted.layout, wanted: wanted };
    return { layout: hostLayout, wanted: null };
  }

  // ---------- numbers and text ----------

  function round(n) {
    return Math.round(n * 10) / 10;
  }

  /**
   * Width of a character in ems. The panel's font is monospaced, so there is nothing to measure for the scripts it has.
   * Others come from a font of the system: an upper estimate, so that a name with emoji is cut rather than run over the edge.
   */
  function charEms(char) {
    var code = char.codePointAt(0);
    if (code === 0x200d || code === 0x2060) return 0; // joiners
    if (code === 0xfe0f) return 0.7; // turns the character before it into an emoji
    if (/\p{M}/u.test(char)) return 0; // an accent or vowel sign on the character before it
    if (code >= 0x1f000 || (code >= 0x2300 && code < 0x2400) || (code >= 0x2600 && code < 0x27c0) || (code >= 0x2b00 && code < 0x2c00)) return 1.3;
    return code < 0x530 || (code >= 0x2000 && code < 0x2600) ? 0.602 : 1.05;
  }

  function textWidth(text, size) {
    return Array.from(String(text)).reduce(function (a, c) { return a + charEms(c); }, 0) * size;
  }

  /** The characters at the start of `text` that fit in `width`. */
  function leading(text, size, width) {
    var used = 0;
    var chars = Array.from(text);
    var end = chars.findIndex(function (c) { return (used += charEms(c) * size) > width; });
    return chars.slice(0, end < 0 ? chars.length : end);
  }

  /** A name and its market, "RELIANCE" and " (NSE)": the market is what tells two holdings apart, so only the name is cut. */
  function nameParts(text) {
    var m = /^(.+)( \([A-Z]+\))$/.exec(text);
    return m ? [m[1], m[2]] : [text, ''];
  }

  /** `text` cut to `width` with an ellipsis; the tooltip always has all of it. */
  function fit(text, size, width) {
    if (textWidth(text, size) <= width) return text;
    var parts = nameParts(text);
    var name = leading(parts[0], size, width - textWidth('\u2026' + parts[1], size));
    if (name.length >= 2) return name.join('') + '\u2026' + parts[1];
    name = leading(text, size, width - textWidth('\u2026', size));
    return name.length ? name.join('') + '\u2026' : '';
  }

  /** Keeps a minus sign on the line of its amount: a browser may break "-\u20b9100" after the sign. */
  function glue(text) {
    return text.replace(/-(?=[\u20b9$])/g, '-\u2060');
  }

  /** An upper estimate, in ems, of a figure in the condensed heading font. */
  function figureEms(text) {
    var ems = 0;
    for (var i = 0; i < text.length; i++) ems += /[,.]/.test(text.charAt(i)) ? 0.28 : 0.56;
    return ems;
  }

  /** At most `count` + 1 round values from `lo` to `hi`. */
  function ticks(lo, hi, count) {
    if (!(hi > lo)) return [lo];
    var raw = (hi - lo) / count;
    var size = Math.pow(10, Math.floor(Math.log10(raw)));
    var step = [1, 2, 2.5, 5, 10].filter(function (k) { return k * size >= raw * 0.999; })[0] * size;
    var out = [];
    for (var i = Math.ceil(lo / step - 1e-6); i * step <= hi + step * 1e-6; i++) out.push(i * step);
    return out;
  }

  /** Decimals it takes to write the multiples of `step` apart: 0 for 20, 1 for 0.5, 3 for 0.005. */
  function decimalsOf(step) {
    for (var d = 0; d < 20; d++) {
      var units = step * Math.pow(10, d);
      if (units > 0.999 && Math.abs(units - Math.round(units)) < 1e-6 * units) return d;
    }
    return 20;
  }

  var formats = {};
  /** Built on first use: an Intl formatter costs milliseconds. */
  function numberFormat(locale, opts) {
    var key = locale + JSON.stringify(opts);
    if (!formats[key]) {
      try {
        formats[key] = new Intl.NumberFormat(locale, opts);
      } catch (e) {
        formats[key] = new Intl.NumberFormat('en-US', opts);
      }
    }
    return formats[key];
  }

  /** The labels of the ticks `steps` of an axis. `signed` marks gains with a plus, for axes that show changes. */
  function axisLabels(axis, steps, signed) {
    var step = steps.length > 1 ? steps[1] - steps[0] : 1;
    var decimals = decimalsOf(step);
    // Below a step of 1 every label has the decimals of the step; larger amounts are shortened, "1.25L".
    var opts = step < 1 ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : { notation: 'compact', maximumFractionDigits: 2 };
    return steps.map(function (v) {
      var sign = v < 0 ? '-' : signed && v > 0 ? '+' : '';
      var size = Math.abs(v);
      if (axis.kind === 'percent') return sign + Number(size.toFixed(Math.max(4, decimals))) + '%';
      return sign + (axis.symbol || '') + (size === 0 ? '0' : numberFormat(axis.locale || 'en-US', opts).format(size));
    });
  }

  /** A value of a stacked layer (never negative), in full. */
  function exactText(axis, v) {
    return axis.kind === 'percent' ? v.toFixed(1) + '%' : (axis.symbol || '') + numberFormat(axis.locale || 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
  }

  // ---------- geometry ----------

  /** A slice from angle a0 to a1 (clockwise from the top); r = 0 for a pie, the radius of the hole for a donut. */
  function slicePath(cx, cy, R, r, a0, a1) {
    function at(radius, a) { return round(cx + radius * Math.sin(a)) + ' ' + round(cy - radius * Math.cos(a)); }
    function ring(radius) {
      return 'M' + at(radius, 0) + 'A' + radius + ' ' + radius + ' 0 1 1 ' + at(radius, Math.PI) + 'A' + radius + ' ' + radius + ' 0 1 1 ' + at(radius, 0) + 'Z';
    }
    // An arc cannot end where it starts, so a slice that is everything is drawn as two halves.
    if (a1 - a0 > 2 * Math.PI - 0.001) return ring(R) + (r ? ring(r) : '');
    var big = a1 - a0 > Math.PI ? 1 : 0;
    var outer = at(R, a0) + 'A' + R + ' ' + R + ' 0 ' + big + ' 1 ' + at(R, a1);
    return r ? 'M' + outer + 'L' + at(r, a1) + 'A' + r + ' ' + r + ' 0 ' + big + ' 0 ' + at(r, a0) + 'Z' : 'M' + cx + ' ' + cy + 'L' + outer + 'Z';
  }

  /** A bar from its zero line to `end`, `thick` wide from `side`, rounded at the data end like the mockups. */
  function barPath(vertical, zero, end, side, thick) {
    var dir = end >= zero ? 1 : -1;
    var r = Math.min(3, Math.abs(end - zero), thick / 2);
    function p(along, across) { return vertical ? round(across) + ' ' + round(along) : round(along) + ' ' + round(across); }
    return (
      'M' + p(zero, side) + 'L' + p(end - dir * r, side) + 'Q' + p(end, side) + ' ' + p(end, side + r) +
      'L' + p(end, side + thick - r) + 'Q' + p(end, side + thick) + ' ' + p(end - dir * r, side + thick) + 'L' + p(zero, side + thick) + 'Z'
    );
  }

  /** Squarified treemap: rectangles for `sizes` that fill width x height, as close to square as they get. */
  function squarify(sizes, width, height) {
    var total = sizes.reduce(function (a, b) { return a + b; }, 0);
    var out = [];
    if (!(total > 0)) return out;
    var areas = sizes.map(function (s) { return (s / total) * width * height; });
    var x = 0, y = 0, w = width, h = height, i = 0;
    /** The worst aspect ratio of a row of areas laid along `side`. */
    function worst(row, side) {
      var sum = row.reduce(function (a, b) { return a + b; }, 0);
      var depth = sum / side;
      return Math.max.apply(null, row.map(function (a) { var length = a / depth; return Math.max(length / depth, depth / length); }));
    }
    while (i < areas.length) {
      var side = Math.min(w, h);
      var row = [areas[i]];
      while (i + row.length < areas.length && worst(row.concat(areas[i + row.length]), side) <= worst(row, side)) row.push(areas[i + row.length]);
      var depth = side > 0 ? row.reduce(function (a, b) { return a + b; }, 0) / side : 0;
      var along = 0;
      row.forEach(function (a) {
        var length = depth > 0 ? a / depth : 0;
        out.push(w >= h ? { x: x, y: y + along, w: depth, h: length } : { x: x + along, y: y, w: length, h: depth });
        along += length;
      });
      if (w >= h) { x += depth; w -= depth; } else { y += depth; h -= depth; }
      i += row.length;
    }
    return out;
  }

  /**
   * Which of the evenly spaced labels to write below an axis: the first, the last, and as many between as leave a gap.
   * `band` is the distance between two neighbours.
   */
  function labelIndexes(labels, band) {
    var n = labels.length;
    if (n < 2) return n ? [0] : [];
    var widest = Math.max.apply(null, labels.map(function (l) { return textWidth(l, 11); })) + 14;
    var parts = Math.min(3, n - 1);
    // The labels stand on whole bands, so some neighbours are closer than an even share of the width.
    while (parts > 1 && Math.floor((n - 1) / parts) * band < widest) parts--;
    var out = [];
    for (var i = 0; i <= parts; i++) out.push(Math.round((i * (n - 1)) / parts));
    // With room for less than two whole labels, only the last stays.
    return (n - 1) * band < widest ? [n - 1] : out;
  }

  /**
   * The mark an arrow key, Home or End goes to from `current`, or -1 for another key. Marks with a `row` (the calendar:
   * a row per weekday, one week after the other) go down through the days with Up and Down; Left and Right keep the
   * weekday and skip the weeks that have no such day.
   */
  function nextMark(marks, current, key) {
    var last = marks.length - 1;
    if (key === 'Home') return 0;
    if (key === 'End') return last;
    var by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[key];
    if (!by) return -1;
    var next = current + by;
    var row = marks[current].row;
    if (row !== undefined && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      while (marks[next] && marks[next].row !== row) next += by;
    }
    return marks[next] ? next : current;
  }

  function hexToRgb(hex) {
    return [1, 3, 5].map(function (i) { return parseInt(hex.slice(i, i + 2), 16); });
  }

  // ---------- the visuals of one panel ----------

  /**
   * host.h / host.icon  panel.js's element builders
   * host.post(message)  sends to the extension
   * host.changed(spark) called after the user changed the layout; spark = the sparkline column came or went
   */
  function create(host) {
    var h = host.h;
    var icon = host.icon;
    var SVG_NS = 'http://www.w3.org/2000/svg';

    var model = null;
    /** The layout on screen, and the user's change it comes from while late states may still arrive (see reconcile). */
    var layout = [];
    var wanted = null;
    var drawerOpen = false;
    /** Card by visual id: { id, el, body, tools, key, width, chart } */
    var cards = {};

    // ---------- svg helpers ----------

    function s(tag, attrs, text) {
      var el = document.createElementNS(SVG_NS, tag);
      for (var k in attrs) if (attrs[k] !== undefined) el.setAttribute(k, typeof attrs[k] === 'number' ? round(attrs[k]) : attrs[k]);
      if (text !== undefined) el.textContent = text;
      return el;
    }
    function label(text, x, y, cls, anchor) {
      return s('text', { x: x, y: y, class: cls, 'text-anchor': anchor || 'start' }, text);
    }
    function line(x1, y1, x2, y2, cls) {
      return s('line', { x1: x1, y1: y1, x2: x2, y2: y2, class: cls });
    }
    /** Sets an attribute or a text only when it changes: a screen reader may read out one that is written again. */
    function put(el, name, value) {
      if (el.getAttribute(name) !== value) el.setAttribute(name, value);
    }
    function write(el, text) {
      if (el.textContent !== text) el.textContent = text;
    }
    /** The see-through area that reacts to the pointer; larger than the mark it belongs to. */
    function hit(x, y, width, height) {
      return s('rect', { x: x, y: y, width: Math.max(0, width), height: Math.max(0, height), class: 'hit' });
    }
    function markGroup(index, kids) {
      var g = s('g', { class: 'mark', 'data-m': index });
      kids.forEach(function (k) { if (k) g.appendChild(k); });
      return g;
    }
    function seriesClass(color) {
      return color >= 0 && color <= 5 ? 's' + color : 'other';
    }

    var heatStops = null;
    /** Between the middle of the heat scale and its red or green end; `share` is -1 to 1. */
    function heatColor(share) {
      if (!heatStops) {
        var css = getComputedStyle(document.documentElement);
        heatStops = ['--heat-down', '--heat-mid', '--heat-up'].map(function (v) { return hexToRgb(css.getPropertyValue(v).trim()); });
      }
      var k = Math.min(1, Math.abs(share));
      var end = heatStops[share < 0 ? 0 : 2];
      return 'rgb(' + heatStops[1].map(function (c, i) { return Math.round(c * (1 - k) + end[i] * k); }).join(', ') + ')';
    }

    // ---------- tooltip ----------

    var tipEl = h('div', { class: 'viz-tip hidden', 'aria-hidden': 'true' });
    /** What the tooltip shows: a mark of a chart. */
    var tip = null;

    function hideTip() {
      if (!tip) return;
      setActive(tip.chart, tip.index, false);
      tip = null;
      tipEl.classList.add('hidden');
      // Not only out of sight: the figures may be the ones that "Hide amounts" takes away.
      tipEl.replaceChildren();
    }

    function setActive(chart, index, on) {
      chart.root.querySelectorAll('[data-m="' + index + '"]').forEach(function (el) { el.classList.toggle('on', on); });
      if (chart.onActive) chart.onActive(on ? index : -1);
    }

    function showTip(chart, index) {
      if (tip && tip.chart === chart && tip.index === index) return;
      hideTip();
      tip = { chart: chart, index: index };
      setActive(chart, index, true);
      var mark = chart.marks[index];
      if (mark.rows) {
        tipEl.replaceChildren.apply(
          tipEl,
          [h('div', { class: 'tip-head', text: mark.head })].concat(
            mark.rows().map(function (r) {
              return h('div', { class: 'tip-row' }, h('span', { class: 'key ' + (r.color === undefined ? 'none' : seriesClass(r.color)) }), h('span', { class: 'name', text: r.label }), h('span', { text: r.text }));
            }),
          ),
        );
      } else {
        tipEl.textContent = glue(mark.title);
      }
      tipEl.classList.remove('hidden');
      placeTip();
    }

    /** Above the mark, or below it when there is no room, and always inside the panel and the window. */
    function placeTip() {
      if (!tip) return;
      var MARGIN = 6;
      var frame = document.getElementById('app').getBoundingClientRect();
      var minX = Math.max(0, frame.left) + MARGIN;
      var maxX = Math.min(document.documentElement.clientWidth, frame.right) - MARGIN;
      tipEl.style.maxWidth = Math.min(340, maxX - minX) + 'px';
      // At the left edge first, so the box is not squeezed by where it was.
      tipEl.style.left = minX + 'px';
      var plot = tip.chart.svg.getBoundingClientRect();
      var mark = tip.chart.marks[tip.index];
      var width = tipEl.offsetWidth;
      var height = tipEl.offsetHeight;
      var top = plot.top + mark.top - height - 8;
      if (top < MARGIN) top = plot.top + mark.bottom + 8;
      top = Math.max(MARGIN, Math.min(top, document.documentElement.clientHeight - height - MARGIN));
      tipEl.style.left = Math.round(Math.max(minX, Math.min(plot.left + mark.x - width / 2, maxX - width))) + 'px';
      tipEl.style.top = Math.round(top) + 'px';
    }

    /**
     * Gives a chart its tooltips: under the pointer, and with the keyboard. The whole chart is one tab stop (three months
     * of days would otherwise be 65); the arrow keys, Home and End walk its marks.
     */
    function wire(chart) {
      var svg = chart.svg;
      chart.current = 0;
      svg.setAttribute('tabindex', '0');
      chart.root.addEventListener('mousemove', function (e) {
        var el = e.target.closest('[data-m]');
        if (el) showTip(chart, Number(el.getAttribute('data-m')));
        else if (tip && tip.chart === chart) chart.leave();
      });
      /** The pointer is off the marks: back to the mark the keyboard is on, if any. */
      chart.leave = function () {
        if (svg.matches(':focus-visible')) showTip(chart, chart.current);
        else hideTip();
      };
      svg.addEventListener('focus', function () {
        if (svg.matches(':focus-visible')) showTip(chart, chart.current);
      });
      svg.addEventListener('blur', hideTip);
      svg.addEventListener('keydown', function (e) {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        var next = nextMark(chart.marks, chart.current, e.key);
        if (next < 0 || chart.marks.length < 2) return;
        e.preventDefault();
        chart.current = next;
        showTip(chart, next);
        var mark = chart.marks[next];
        say(mark.title || mark.head + ': ' + mark.rows().map(function (r) { return r.label + ' ' + r.text; }).join(', '), true);
      });
      return chart;
    }

    /** The svg of a chart. `text` says in a sentence what it shows; the figures follow it in visually hidden text. */
    function plot(width, height, text) {
      return s('svg', { class: 'viz-plot', width: width, height: height, viewBox: '0 0 ' + round(width) + ' ' + round(height), role: 'img', 'aria-label': text });
    }

    // ---------- one function per kind of data ----------
    // Each takes the data, the width of the card and the visual's name, and returns { root, svg, marks }: a mark is
    // { x, top, bottom, title } in pixels of the svg. Without marks (the key figures) only the root.

    function legend(items, twoColumns) {
      return h.apply(null, ['ul', { class: 'viz-legend' + (twoColumns ? ' two' : ''), 'aria-hidden': 'true' }].concat(
        items.map(function (it, i) {
          return h(
            'li',
            { 'data-m': it.mark === false ? undefined : String(i) },
            h('span', { class: 'key ' + seriesClass(it.color) }),
            h('span', { class: 'name', text: nameParts(it.label)[0] }),
            h('span', { class: 'market', text: nameParts(it.label)[1].trim() }),
            it.text ? h('span', { class: 'share', text: it.text }) : null,
          );
        }),
      ));
    }

    function pie(d, width, name) {
      var beside = width >= 330;
      var legendHeight = beside ? 0 : Math.ceil(d.slices.length / 2) * 20 + 14;
      var notes = d.notes.slice();
      var size, radius, holeRadius, figure;
      /** The largest circle beside or above the legend and the notes, and the size of the figure in its hole. */
      function measure() {
        var notesHeight = notes.reduce(function (a, n) { return a + Math.ceil(textWidth(n, 12) / width) * 18; }, notes.length ? 12 : 0);
        size = Math.max(110, Math.min(196, beside ? width * 0.46 : width, BODY_HEIGHT - legendHeight - notesHeight));
        radius = size / 2 - 2;
        holeRadius = d.hole ? round(radius * 0.66) : 0;
        var chord = 2 * Math.sqrt(Math.max(0, holeRadius * holeRadius - 20 * 20)) - 6;
        figure = d.center ? Math.min(20, chord / figureEms(d.center[0])) : 0;
      }
      measure();
      var center = d.center;
      if (center && figure < 11) {
        // Too long for the hole at a readable size: it goes below the donut instead.
        notes.unshift(center[0]);
        measure();
        center = ['', center[1]];
      }

      var top3 = d.slices.slice(0, 3).map(function (x) { return x.label + ' ' + x.shareText; }).join(', ');
      var svg = plot(size, size, name + ': ' + top3 + (d.slices.length > 3 ? ' and ' + (d.slices.length - 3) + ' more' : '') + '.');
      var c = size / 2;
      var total = d.slices.reduce(function (a, x) { return a + x.share; }, 0) || 1;
      var angle = 0;
      var marks = d.slices.map(function (x, i) {
        var from = angle;
        angle += (x.share / total) * 2 * Math.PI;
        var middle = (from + angle) / 2;
        // A share that rounds to 0 has no slice, only its row in the legend and its stop for the keyboard.
        var slice = x.share > 0 ? s('path', { d: slicePath(c, c, round(radius), holeRadius, from, angle), 'fill-rule': 'evenodd', class: 'shape slice ' + seriesClass(x.color) }) : null;
        svg.appendChild(markGroup(i, [slice]));
        var y = c - (radius + holeRadius) / 2 * Math.cos(middle);
        return { x: c + (radius + holeRadius) / 2 * Math.sin(middle), top: y - 4, bottom: y + 4, title: x.title };
      });
      if (center) {
        var big = s('text', { x: c, y: c - 1, class: 'figure', 'text-anchor': 'middle', 'font-size': Math.floor(figure * 10) / 10 }, center[0]);
        svg.appendChild(big);
        svg.appendChild(label(center[1], c, center[0] ? c + 16 : c + 4, 't12 sub', 'middle'));
      }
      var list = legend(d.slices.map(function (x) { return { label: x.label, text: x.shareText, color: x.color }; }), !beside);
      return {
        root: h(
          'div',
          { class: 'viz-pie-card' },
          h('div', { class: 'viz-pie' + (beside ? ' beside' : '') }, svg, list),
          notes.length ? h.apply(null, ['div', { class: 'viz-notes' }].concat(notes.map(function (n) { return h('div', { text: glue(n) }); }))) : null,
        ),
        svg: svg,
        marks: marks,
      };
    }

    /** Rows of label, bar and value; used for the bars, and for columns that are too narrow for their values. */
    function rowsChart(rows, width, text) {
      var n = rows.length;
      var rowHeight = Math.min(38, BODY_HEIGHT / n);
      var thick = Math.min(16, rowHeight - 6);
      var height = rowHeight * n;
      var svg = plot(width, height, text);
      function widest(list, f) { return Math.max.apply(null, [0].concat(list.map(f))); }
      var labelWidth = Math.min(widest(rows, function (r) { return textWidth(r.label, 12); }), width * 0.34);
      var gains = rows.filter(function (r) { return r.value >= 0; });
      var losses = rows.filter(function (r) { return r.value < 0; });
      var high = widest(gains, function (r) { return r.value; });
      var low = widest(losses, function (r) { return -r.value; });
      var valueWidth = function (r) { return textWidth(r.text, 12); };
      // Very long amounts in a narrow card take from the names, not from the bars.
      labelWidth = Math.max(40, Math.min(labelWidth, width - widest(rows, valueWidth) - 60));
      var left = labelWidth + 14;
      // The value stands at the end of its bar while that leaves the bars enough room, else in a column on the right.
      var roomLeft = losses.length ? widest(losses, valueWidth) + 7 : 0;
      var roomRight = widest(gains, valueWidth) + 7;
      var atEnd = width - left - roomLeft - roomRight >= Math.max(70, width * 0.25);
      if (!atEnd) {
        roomLeft = 0;
        roomRight = widest(rows, valueWidth) + 8;
      }
      var scale = Math.max(0, width - left - roomLeft - roomRight - 2) / (high + low || 1);
      var zero = left + roomLeft + low * scale + 1;
      svg.appendChild(line(zero, 0, zero, height, 'rule'));
      var marks = rows.map(function (r, i) {
        var y = i * rowHeight;
        var middle = y + rowHeight / 2;
        var sign = r.value < 0 ? -1 : 1;
        var start = zero + sign;
        var end = start + sign * Math.max(r.value === 0 ? 0 : 1.5, Math.abs(r.value) * scale - 1);
        svg.appendChild(
          markGroup(i, [
            hit(0, y, width, rowHeight),
            label(fit(r.label, 12, labelWidth + 1), 0, middle + 4, 't12 strong'),
            r.value === 0 ? null : s('path', { d: barPath(false, start, end, middle - thick / 2, thick), class: 'shape bar ' + r.tone }),
            atEnd ? label(r.text, end + sign * 6, middle + 4, 't12 ink', sign < 0 ? 'end' : 'start') : label(r.text, width, middle + 4, 't12 ink', 'end'),
          ]),
        );
        return { x: Math.max(left, (start + end) / 2), top: middle - thick / 2, bottom: middle + thick / 2, title: r.title };
      });
      return { root: h('div', { class: 'viz-chart' }, svg), svg: svg, marks: marks };
    }

    function bars(d, width, name) {
      var best = d.rows[0];
      var worst = d.rows.reduce(function (a, r) { return r.value < a.value ? r : a; }, d.rows[0]);
      var text = !best ? name : d.rows.length === 1 ? name + ': ' + best.title : name + ': best ' + best.label + ' ' + best.text + ', worst ' + worst.label + ' ' + worst.text + '.';
      return rowsChart(d.rows, width, text);
    }

    /** By the value as it is written: what reads 0.00 is neither a gain nor a loss. */
    function toneOf(value) {
      return value >= 0.005 ? 'gain' : value <= -0.005 ? 'loss' : 'neutral';
    }

    function columns(d, width, name) {
      var cols = d.columns;
      var n = cols.length;
      var best = 0, worst = 0;
      cols.forEach(function (c, i) {
        if (c.value > cols[best].value) best = i;
        if (c.value < cols[worst].value) worst = i;
      });
      var text = name + ', ' + cols[0].label + ' to ' + cols[n - 1].label + ': highest ' + cols[best].label + ' ' + cols[best].text + ', lowest ' + cols[worst].label + ' ' + cols[worst].text + '.';
      var valueSize = d.labelAll ? 13 : 11;
      if (d.labelAll) {
        var longest = cols.reduce(function (a, c) { return textWidth(c.text, 11) > textWidth(a, 11) ? c.text : a; }, '');
        if (textWidth(longest, 13) + 6 > width / n) valueSize = 11;
        if (textWidth(longest, 11) + 4 > width / n) {
          return rowsChart(cols.map(function (c) { return { label: c.label, value: c.value, text: c.text, title: c.title, tone: toneOf(c.value) }; }), width, text);
        }
      }

      var svg = plot(width, BODY_HEIGHT, text);
      var high = Math.max(0, cols[best].value);
      var low = Math.min(0, cols[worst].value);
      if (high === low) high = 1;
      var top = 24;
      var bottom = BODY_HEIGHT - 26 - (low < 0 ? 20 : 4);
      function y(v) { return top + ((high - v) * (bottom - top)) / (high - low); }
      var left = 0;
      if (!d.labelAll) {
        var steps = ticks(low, high, 5);
        var names = axisLabels(d.axis, steps, true);
        left = Math.max.apply(null, names.map(function (t) { return textWidth(t, 11); })) + 8;
        steps.forEach(function (v, i) {
          if (v !== 0) svg.appendChild(line(left, y(v), width, y(v), 'grid'));
          svg.appendChild(label(names[i], left - 8, y(v) + 4, 't11 sub', 'end'));
        });
      }
      var band = (width - left) / n;
      var thick = Math.max(2, Math.min(24, band * (d.labelAll ? 0.5 : 0.62)));
      svg.appendChild(line(left, y(0), width, y(0), 'rule'));
      /** The value above or below its column, moved sideways where it would leave the chart. */
      function valueLabel(i) {
        var c = cols[i];
        var half = textWidth(c.text, valueSize) / 2;
        var x = Math.max(half, Math.min(width - half, left + (i + 0.5) * band));
        return label(c.text, x, c.value < 0 ? y(c.value) + valueSize + 3 : y(c.value) - 7, 't' + valueSize + ' strong', 'middle');
      }
      var marks = cols.map(function (c, i) {
        var x = left + (i + 0.5) * band;
        var end = y(c.value);
        if (c.value !== 0 && Math.abs(end - y(0)) < 1.5) end = y(0) + (c.value > 0 ? -1.5 : 1.5);
        svg.appendChild(
          markGroup(i, [
            hit(left + i * band, 0, band, BODY_HEIGHT),
            c.value === 0 ? null : s('path', { d: barPath(true, y(0), end, x - thick / 2, thick), class: 'shape bar ' + toneOf(c.value) }),
            d.labelAll ? valueLabel(i) : null,
          ]),
        );
        return { x: x, top: Math.min(end, y(0)), bottom: Math.max(end, y(0)), title: c.title };
      });
      if (!d.labelAll) {
        if (cols[best].value > 0) svg.appendChild(valueLabel(best));
        if (cols[worst].value < 0) svg.appendChild(valueLabel(worst));
      }
      var days = cols.map(function (c) { return c.label; });
      var shown = d.labelAll ? days.map(function (_, i) { return i; }) : labelIndexes(days, band);
      xLabels(svg, days, shown, function (i) { return left + (i + 0.5) * band; }, left, width, BODY_HEIGHT - 5, d.labelAll ? 't13 sub' : 't11 sub');
      return { root: h('div', { class: 'viz-chart' }, svg), svg: svg, marks: marks };
    }

    /** Labels along the bottom; the outer ones stay inside `from`..`to`, and one between that they then touch is left out. */
    function xLabels(svg, labels, shown, x, from, to, y, cls) {
      var at = shown.map(function (i) {
        var half = textWidth(labels[i], 11) / 2;
        return { text: labels[i], half: half, x: Math.max(from + half, Math.min(to - half, x(i))) };
      });
      function touch(a, b) { return b.x - b.half - a.x - a.half < 4; }
      var last = at.length - 1;
      at.forEach(function (l, i) {
        if (i > 0 && i < last && (touch(at[0], l) || touch(l, at[last]))) return;
        svg.appendChild(label(l.text, l.x, y, cls, 'middle'));
      });
    }

    function stack(d, width, name) {
      var n = d.labels.length;
      var beside = width >= 400;
      var layers = d.layers;
      var legendText = Math.min(Math.max.apply(null, layers.map(function (l) { return textWidth(l.label, 12); })), width * 0.24);
      var right = beside ? legendText + 24 : 4;
      var height = beside ? BODY_HEIGHT : BODY_HEIGHT - Math.ceil(layers.length / 2) * 20 - 10;
      var totals = d.labels.map(function (_, i) { return layers.reduce(function (a, l) { return a + l.values[i]; }, 0); });
      var percent = d.axis.kind === 'percent';
      var high = percent ? 100 : Math.max.apply(null, totals) * 1.02 || 1;
      var steps = percent ? [0, 25, 50, 75, 100] : ticks(0, high, 5);
      var names = axisLabels(d.axis, steps).map(function (t, i) { return steps[i] === 0 && !percent ? '0' : t; });
      var left = Math.max.apply(null, names.map(function (t) { return textWidth(t, 11); })) + 8;
      var top = 8;
      var bottom = height - 26;
      function y(v) { return top + ((high - v) * (bottom - top)) / high; }
      var span = width - left - right;
      function x(i) { return n > 1 ? left + (i * span) / (n - 1) : left + span / 2; }
      var svg = plot(width, height, name + ', ' + d.labels[0] + ' to ' + d.labels[n - 1] + '. From the bottom: ' + layers.map(function (l) { return l.label; }).join(', ') + '.');
      steps.forEach(function (v, i) {
        svg.appendChild(line(left, y(v), left + span, y(v), v === 0 ? 'rule' : 'grid'));
        svg.appendChild(label(names[i], left - 8, y(v) + 4, 't11 sub', 'end'));
      });

      // One day only: a band across the plot.
      var across = n > 1 ? d.labels.map(function (_, i) { return [x(i), i]; }) : [[left, 0], [left + span, 0]];
      var base = d.labels.map(function () { return 0; });
      var middles = layers.map(function (l) {
        var upper = base.map(function (b, i) { return b + l.values[i]; });
        function edge(values) { return across.map(function (p) { return round(p[0]) + ' ' + round(y(values[p[1]])); }); }
        svg.appendChild(s('path', { d: 'M' + edge(upper).concat(edge(base).reverse()).join('L') + 'Z', class: 'layer ' + seriesClass(l.color) }));
        var middle = y((upper[n - 1] + base[n - 1]) / 2);
        base = upper;
        return middle;
      });

      if (beside) {
        // Each name at the height of its layer on the last day, spread out where they would touch (the first is the lowest).
        var STEP = 17;
        var at = middles.slice();
        for (var i = 1; i < at.length; i++) at[i] = Math.min(at[i], at[i - 1] - STEP);
        at[at.length - 1] = Math.max(top + 5, at[at.length - 1]);
        for (var j = at.length - 2; j >= 0; j--) at[j] = Math.max(at[j], at[j + 1] + STEP);
        layers.forEach(function (l, k) {
          svg.appendChild(s('rect', { x: left + span + 9, y: at[k] - 5, width: 9, height: 9, class: seriesClass(l.color) }));
          svg.appendChild(label(fit(l.label, 12, legendText + 1), left + span + 23, at[k] + 4, 't12 ink'));
        });
      }

      var cross = line(0, top, 0, bottom, 'cross hidden');
      svg.appendChild(cross);
      var band = n > 1 ? span / (n - 1) : span;
      var marks = d.labels.map(function (_, i) {
        var from = Math.max(left, x(i) - band / 2);
        svg.appendChild(markGroup(i, [hit(from, 0, Math.min(left + span, x(i) + band / 2) - from, height)]));
        return {
          x: x(i),
          top: y(totals[i]),
          bottom: bottom,
          head: d.titles[i],
          rows: function () {
            var rows = layers.map(function (l) { return { label: l.label, color: l.color, text: exactText(d.axis, l.values[i]) }; }).reverse();
            return percent ? rows : rows.concat({ label: 'Total', text: exactText(d.axis, totals[i]) });
          },
        };
      });
      xLabels(svg, d.labels, labelIndexes(d.labels, band), x, left, left + span, height - 8, 't11 sub');
      return {
        root: h('div', { class: 'viz-chart' }, svg, beside ? null : legend(layers.map(function (l) { return { label: l.label, color: l.color, mark: false }; }), true)),
        svg: svg,
        marks: marks,
        onActive: function (i) {
          cross.classList.toggle('hidden', i < 0);
          if (i >= 0) {
            cross.setAttribute('x1', round(x(i)));
            cross.setAttribute('x2', round(x(i)));
          }
        },
        /** The figures as a table: a sentence per day would be hard to follow. */
        text: function () {
          var head = h.apply(null, ['tr', null, h('th', { text: 'Day' })].concat(layers.map(function (l) { return h('th', { text: l.label }); })));
          var rows = d.titles.map(function (t, i) {
            return h.apply(null, ['tr', null, h('th', { text: t })].concat(layers.map(function (l) { return h('td', { text: exactText(d.axis, l.values[i]) }); })));
          });
          var caption = h('caption', { text: layers.map(function (l) { return l.title; }).join('. ') });
          return h('table', null, caption, h('thead', null, head), h.apply(null, ['tbody', null].concat(rows)));
        },
      };
    }

    function map(d, width, name) {
      var GAP = 2;
      var svg = plot(width, BODY_HEIGHT, name + ', tile size is value: ' + d.tiles.slice(0, 3).map(function (t) { return t.label + ' ' + t.text; }).join(', ') + (d.tiles.length > 3 ? ' and ' + (d.tiles.length - 3) + ' more' : '') + ' today.');
      var rects = squarify(d.tiles.map(function (t) { return t.share; }), width + GAP, BODY_HEIGHT + GAP);
      var marks = d.tiles.map(function (t, i) {
        var r = rects[i] || { x: 0, y: 0, w: 0, h: 0 };
        var w = Math.max(0, r.w - GAP);
        var tall = Math.max(0, r.h - GAP);
        var pad = w < 80 || tall < 50 ? 6 : 10;
        var named = tall >= 24 && textWidth(t.label, 13) + 2 * pad <= w;
        var changeFits = named && tall >= 42 && textWidth(t.text, 12) + 2 * pad <= w;
        svg.appendChild(
          markGroup(i, [
            s('rect', { x: r.x, y: r.y, width: w, height: tall, rx: 2, class: 'shape tile', fill: heatColor(t.change / MAP_FULL_COLOUR) }),
            named ? label(t.label, r.x + pad, r.y + pad + 11, 't13 tile-text strong') : null,
            changeFits ? label(t.text, r.x + pad, r.y + pad + 28, 't12 tile-text') : null,
          ]),
        );
        return { x: r.x + w / 2, top: r.y + Math.min(tall / 2, 46), bottom: r.y + Math.min(tall / 2, 46), title: t.title };
      });
      return { root: h('div', { class: 'viz-chart' }, svg), svg: svg, marks: marks };
    }

    function calendar(d, width, name) {
      // A new portfolio has only a week or two: the weeks before them are drawn as empty cells, so the calendar has its
      // usual shape from the first day on.
      var before = Math.max(0, CALENDAR_WEEKS - d.weeks.length);
      var n = before + d.weeks.length;
      var left = 34;
      var top = 26;
      var cellWidth = Math.min(56, (width - left) / n);
      var cellHeight = Math.max(20, Math.min(27, cellWidth));
      var plotWidth = left + cellWidth * n;
      var scaleTop = top + d.rows.length * cellHeight + 18;
      var svg = plot(plotWidth, scaleTop + 14, '');
      d.rows.forEach(function (day, i) {
        if (i % 2 === 0) svg.appendChild(label(day, 0, top + i * cellHeight + cellHeight / 2 + 3, 't11 sub'));
      });
      // A month that starts right before the next one (a window that begins at the end of a month) is left out.
      var months = d.weeks.map(function (w, i) { return { text: w.month, x: left + (before + i) * cellWidth }; }).filter(function (m) { return m.text; });
      months.forEach(function (m, i) {
        if (i + 1 < months.length && m.x + textWidth(m.text, 11) + 4 > months[i + 1].x) return;
        svg.appendChild(label(m.text, Math.min(m.x, plotWidth - textWidth(m.text, 11)), 14, 't11 sub'));
      });
      function cell(x, y, attrs) {
        return s('rect', Object.assign({ x: x, y: y, width: cellWidth - 3, height: cellHeight - 3, rx: 2 }, attrs));
      }
      for (var e = 0; e < before * d.rows.length; e++) {
        svg.appendChild(cell(left + Math.floor(e / d.rows.length) * cellWidth, top + (e % d.rows.length) * cellHeight, { class: 'empty-day' }));
      }
      var marks = [];
      var up = 0;
      d.weeks.forEach(function (week, i) {
        week.days.forEach(function (day, row) {
          var x = left + (before + i) * cellWidth;
          var y = top + row * cellHeight;
          if (!day) {
            if (before) svg.appendChild(cell(x, y, { class: 'empty-day' }));
            return;
          }
          if (day.value > 0) up++;
          svg.appendChild(markGroup(marks.length, [hit(x, y, cellWidth, cellHeight), cell(x, y, { class: 'shape tile', fill: heatColor(day.value / d.max) })]));
          marks.push({ x: x + cellWidth / 2, top: y, bottom: y + cellHeight, title: day.title, row: row });
        });
      });
      svg.setAttribute('aria-label', name + ': the change on each of ' + marks.length + ' days, ' + up + ' of them up.');

      var ends = ['-' + d.max + '%', '+' + d.max + '%'];
      var endWidth = textWidth(ends[0], 11) + 8;
      var swatch = Math.min(20, (plotWidth - left - 2 * endWidth) / 9);
      svg.appendChild(label(ends[0], left, scaleTop + 10, 't11 sub'));
      for (var k = 0; k < 9; k++) svg.appendChild(s('rect', { x: left + endWidth + k * swatch, y: scaleTop, width: swatch - 2, height: 12, fill: heatColor((k - 4) / 4) }));
      svg.appendChild(label(ends[1], left + endWidth + 9 * swatch + 6, scaleTop + 10, 't11 sub'));
      return { root: h('div', { class: 'viz-chart' }, svg), svg: svg, marks: marks };
    }

    function stats(d, width) {
      return {
        root: h.apply(null, ['dl', { class: 'viz-stats' + (width >= 400 ? ' three' : '') }].concat(
          d.stats.map(function (x) {
            return h('div', null, h('dt', { text: x.label }), h('dd', { class: ('value ' + (x.tone || '')).trim(), text: x.value }), h('dd', { class: 'note', text: x.note || '\u00a0' }));
          }),
        )),
      };
    }

    var DRAW = { pie: pie, bars: bars, map: map, stats: stats, columns: columns, stack: stack, calendar: calendar };

    // ---------- sparklines ----------

    /** Drawn sparklines by holding id: the table is rebuilt with every state, the lines are put back. */
    var sparks = {};
    /** The new line of the holding whose old one has the focus; it gets it in settle(), once it is in the page. */
    var refocus = null;

    /** The content of a holding's "30 days" cell: its line, or a dash while loading or when it has none. */
    function sparkCell(holdingId) {
      var it = itemFor('spark');
      var row = it.status === 'ready' && it.data.rows[holdingId];
      if (!row) return h('span', { class: 'muted', title: it.status === 'ready' ? 'No price history' : it.message, text: '--' });
      var key = JSON.stringify(row);
      var old = sparks[holdingId];
      if (old && old.key === key) return old.el;
      sparks[holdingId] = { key: key, el: spark(row) };
      if (old && old.el === document.activeElement) refocus = sparks[holdingId].el;
      return sparks[holdingId].el;
    }

    function spark(row) {
      var W = 104, H = 26;
      var last = row.points.length - 1;
      var svg = plot(W, H, row.title);
      svg.setAttribute('class', 'viz-plot viz-spark');
      var points = row.points.map(function (p, i) { return round(2 + (i * (W - 4)) / Math.max(1, last)) + ' ' + round(3 + (1 - p) * (H - 6)); });
      svg.appendChild(markGroup(0, [hit(0, 0, W, H), s('path', { d: 'M' + points.join('L'), class: 'spark-line ' + (row.up ? 'gain' : 'loss') })]));
      var chart = { root: svg, svg: svg, marks: [{ x: W / 2, top: 0, bottom: H, title: row.title }] };
      return wire(chart).svg;
    }

    // ---------- cards ----------

    function def(id) {
      return model.visuals.catalogue.filter(function (d) { return d.id === id; })[0];
    }
    function onBoard(id) {
      var d = def(id);
      return !!d && d.placement === 'board';
    }
    function itemFor(id) {
      var found = model.visuals.items.filter(function (it) { return it.id === id; })[0];
      // Just added: the extension has not answered yet.
      return found || { id: id, status: 'loading', message: 'Loading...' };
    }

    var resized = null;
    /** Redraws the cards whose width changed. In the next frame, so drawing cannot trigger the observer again. */
    var observer = null;
    function observe(el) {
      if (!observer) {
        observer = new ResizeObserver(function () {
          if (resized) return;
          resized = requestAnimationFrame(function () {
            resized = null;
            Object.keys(cards).forEach(function (id) { drawCard(cards[id]); });
            placeTip();
          });
        });
      }
      observer.observe(el);
    }

    function newCard(id) {
      var body = h('div', { class: 'viz-body' });
      var head = h('div', { class: 'section-head' }, h('h2', { text: def(id).name }));
      var card = { id: id, el: h('section', { class: 'sheet viz-card', 'data-visual': id, 'aria-label': def(id).name }, head, body), head: head, body: body, tools: null, key: '', width: 0, chart: null };
      observe(body);
      return card;
    }

    function removeCard(id) {
      if (tip && tip.chart === cards[id].chart) hideTip();
      observer.unobserve(cards[id].body);
      cards[id].el.remove();
      delete cards[id];
    }

    /** Draws a card unless it already shows this item at this width. */
    function drawCard(card) {
      var width = card.body.clientWidth;
      if (width === 0) return; // not laid out yet; the observer calls again
      var it = itemFor(card.id);
      var key = JSON.stringify(it);
      if (card.key === key && card.width === width) return;
      var wasReady = card.chart;
      if (card.key === key && it.status !== 'ready') {
        card.width = width;
        return;
      }
      card.key = key;
      card.width = width;
      card.body.setAttribute('aria-busy', it.status === 'loading' ? 'true' : 'false');
      if (it.status !== 'ready') {
        if (tip && tip.chart === wasReady) hideTip();
        card.chart = null;
        card.body.replaceChildren(h('div', { class: 'viz-msg', text: it.message }));
        return;
      }
      var chart = DRAW[it.data.kind](it.data, width, def(card.id).name);
      var focused = !!wasReady && !!wasReady.svg && document.activeElement === wasReady.svg;
      var hovered = tip && tip.chart === wasReady ? tip.index : -1;
      if (hovered >= 0) hideTip();
      card.chart = chart;
      card.body.replaceChildren(chart.root);
      if (!chart.marks) return;
      card.body.appendChild(h('div', { class: 'visually-hidden' }, chart.text ? chart.text() : h.apply(null, ['ul', null].concat(chart.marks.map(function (m) { return h('li', { text: m.title }); })))));
      wire(chart);
      // New figures under the pointer or the focus: carry on where the old chart was.
      if (wasReady) chart.current = Math.min(wasReady.current || 0, chart.marks.length - 1);
      if (focused) chart.svg.focus({ preventScroll: true });
      if (hovered >= 0 && hovered < chart.marks.length) showTip(chart, hovered);
    }

    /** Puts `els` after the value chart in this order. The one with the focus stays put and the others move around it. */
    function arrange(els) {
      var now = Array.prototype.slice.call(elBoard.children, 1);
      if (els.every(function (el, i) { return now[i] === el; })) return;
      var pivot = els.filter(function (el) { return el.contains(document.activeElement); })[0];
      els.forEach(function (el, i) {
        if (el !== pivot) elBoard.insertBefore(el, pivot && i < els.indexOf(pivot) ? pivot : null);
      });
    }

    // ---------- the drawer ----------

    var elBoard = host.board;
    var elLive = h('div', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
    var elNote = h('p', { class: 'board-note' });
    var elDrawer = null;
    var elCount = h('p', { class: 'drawer-count' });
    var toggles = {};
    var elRoot = h('div', { class: 'workspace' }, elBoard, elLive);
    var addButton = h('button', { class: 'icon-btn labelled', type: 'button', 'aria-expanded': 'false', onclick: function () { setDrawer(!drawerOpen); } }, icon('plus'), 'Add visual');

    /** The live region holds the figures of a mark, not a message about the layout. */
    var saidFigures = false;
    function say(text, figures) {
      elLive.textContent = text;
      saidFigures = !!figures;
    }
    function countText() {
      return layout.length + ' of ' + model.visuals.catalogue.length + ' shown';
    }

    function buildDrawer() {
      var list = h('div', { class: 'drawer-list' });
      model.visuals.catalogue.forEach(function (d) {
        var state = h('span', { class: 'drawer-state', 'aria-hidden': 'true' });
        var b = h(
          'button',
          { class: 'drawer-item', type: 'button', 'aria-pressed': 'false', onclick: function () { toggle(d.id); } },
          h('span', { class: 'drawer-text' }, h('span', { class: 'drawer-name', text: d.name }), ' ', h('span', { class: 'drawer-hint', text: d.note })),
          state,
        );
        toggles[d.id] = { button: b, state: state };
        list.appendChild(b);
      });
      elDrawer = h(
        'aside',
        { class: 'drawer', id: 'visuals-drawer', 'aria-label': 'Add visuals', tabindex: '-1' },
        h('div', { class: 'drawer-head' }, h('h2', { text: 'Add visuals' }), h('button', { class: 'btn', type: 'button', text: 'Done', onclick: function () { setDrawer(false); } })),
        elCount,
        list,
        h('div', null, h('button', { class: 'drawer-reset', type: 'button', text: 'Reset to default', onclick: reset })),
      );
    }

    function setDrawer(open) {
      if (open === drawerOpen) return;
      drawerOpen = open;
      update();
      if (!open) {
        addButton.focus();
        return;
      }
      // The drawer can be taller than the window: bring its top into view only when that is out of sight.
      elDrawer.focus({ preventScroll: true });
      var top = elDrawer.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight * 0.6) elDrawer.scrollIntoView({ block: 'start' });
    }

    function showDrawer(shown) {
      put(addButton, 'aria-expanded', shown ? 'true' : 'false');
      addButton.classList.toggle('on', shown);
      elRoot.classList.toggle('with-drawer', shown);
      if (!shown) {
        addButton.removeAttribute('aria-controls');
        if (elDrawer) elDrawer.remove();
        return;
      }
      if (!elDrawer) buildDrawer();
      put(addButton, 'aria-controls', elDrawer.id);
      if (!elDrawer.isConnected) elRoot.insertBefore(elDrawer, elBoard);
      write(elCount, countText() + '. Saved on this computer.');
      Object.keys(toggles).forEach(function (id) {
        var on = layout.indexOf(id) >= 0;
        put(toggles[id].button, 'aria-pressed', on ? 'true' : 'false');
        write(toggles[id].state, on ? 'Remove' : 'Add');
      });
    }

    /** The Move and Remove buttons of a card, present only while the drawer is open. */
    function showTools(card, shown, index, count) {
      if (!shown) {
        if (card.tools) card.tools.el.remove();
        card.tools = null;
        return;
      }
      if (!card.tools) {
        var name = def(card.id).name;
        var tool = function (iconName, text, onclick) {
          return h('button', { class: 'viz-tool', type: 'button', title: text, 'aria-label': text + ': ' + name, onclick: onclick }, icon(iconName));
        };
        var earlier = tool('up', 'Move earlier', function () { move(card.id, -1); });
        var later = tool('down', 'Move later', function () { move(card.id, 1); });
        var remove = tool('close', 'Remove', function () { removeFromBoard(card.id); });
        card.tools = { el: h('div', { class: 'viz-tools' }, earlier, later, remove), earlier: earlier, later: later, remove: remove };
        card.head.appendChild(card.tools.el);
      }
      // Not `disabled`: a button that is reached by moving a card to the end must keep the focus.
      put(card.tools.earlier, 'aria-disabled', index === 0 ? 'true' : 'false');
      put(card.tools.later, 'aria-disabled', index === count - 1 ? 'true' : 'false');
    }

    // ---------- the user's changes ----------

    function change(next, message) {
      if (next.join() === layout.join()) return;
      var sparkBefore = hasSpark();
      wanted = changed(wanted, layout, next, Date.now());
      layout = next;
      host.post({ type: 'setVisuals', visuals: next.slice() });
      update();
      say(message + ' ' + countText() + '.');
      host.changed(sparkBefore !== hasSpark());
    }

    function toggle(id) {
      var on = layout.indexOf(id) >= 0;
      change(on ? layout.filter(function (x) { return x !== id; }) : layout.concat(id), def(id).name + (on ? ' removed.' : ' added.'));
    }

    function move(id, by) {
      var next = moved(layout, id, by, onBoard);
      var board = next.filter(onBoard);
      change(next, def(id).name + ' moved to position ' + (board.indexOf(id) + 1) + ' of ' + board.length + '.');
    }

    /** Removes a card from its own button; the focus goes to the same button of the card that takes its place. */
    function removeFromBoard(id) {
      var board = layout.filter(onBoard);
      var at = board.indexOf(id);
      var next = board[at + 1] || board[at - 1];
      toggle(id);
      if (next && cards[next]) cards[next].tools.remove.focus();
      else toggles[id].button.focus();
    }

    function reset() {
      change(DEFAULT_LAYOUT.slice(), 'Reset to the default visuals.');
    }

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      hideTip();
      if (drawerOpen && elDrawer.isConnected) setDrawer(false);
    });
    // Scrolling moves the marks but not the tooltip, which is fixed to the window.
    // Not a mouseleave on each chart: one that is redrawn under the pointer never gets it, and its tooltip would stay.
    document.addEventListener('mousemove', function (e) {
      if (tip && !tip.chart.root.contains(e.target)) tip.chart.leave();
    });
    document.documentElement.addEventListener('mouseleave', function () {
      if (tip) tip.chart.leave();
    });
    window.addEventListener('scroll', placeTip, { capture: true, passive: true });
    document.body.appendChild(tipEl);

    // ---------- rendering ----------

    function hasSpark() {
      return !!model && !model.empty && model.view !== 'heatmap' && layout.indexOf('spark') >= 0;
    }

    function update() {
      var heat = model.view === 'heatmap';
      var ids = heat || model.empty ? [] : layout.filter(onBoard);
      var drawer = drawerOpen && !heat;
      showDrawer(drawer);

      Object.keys(cards).forEach(function (id) { if (ids.indexOf(id) < 0) removeCard(id); });
      ids.forEach(function (id, i) {
        if (!cards[id]) cards[id] = newCard(id);
        showTools(cards[id], drawer, i, ids.length);
      });
      var note = drawer && ids.length === 0;
      if (note) write(elNote, model.empty ? 'Your visuals appear here once you add a holding.' : 'No visuals yet. Pick one from the list.');
      else elNote.remove();
      arrange(note ? [elNote] : ids.map(function (id) { return cards[id].el; }));
      // An empty workspace would leave a gap in the panel.
      elRoot.classList.toggle('hidden', heat || (model.empty && !drawer));
      ids.forEach(function (id) { drawCard(cards[id]); });
      if (!hasSpark()) sparks = {};
    }

    /** Shows the visuals of a new PanelModel. */
    function render(next) {
      var before = model;
      model = next;
      if (before) {
        // What was announced or stands in the tooltip must not outlive the figures it came from. A card that stays as it
        // is keeps its tooltip, and drawCard() renews that of a card with new figures.
        var other = before.view !== next.view || before.hideAmounts !== next.hideAmounts || before.baseCurrency !== next.baseCurrency;
        if (other || (saidFigures && JSON.stringify(before.visuals.items) !== JSON.stringify(next.visuals.items))) say('');
        if (before.view !== next.view) hideTip();
      }
      var r = reconcile(wanted, model.visuals.layout, Date.now());
      wanted = r.wanted;
      layout = r.layout;
      update();
    }

    /** Call after the holdings table was rebuilt: what belongs to sparklines that are gone goes too. */
    function settle() {
      if (tip && !tip.chart.svg.isConnected) hideTip();
      Object.keys(sparks).forEach(function (id) { if (!sparks[id].el.isConnected) delete sparks[id]; });
      if (refocus) refocus.focus({ preventScroll: true });
      refocus = null;
    }

    return {
      /** Holds the board and, while it is open, the drawer. */
      el: elRoot,
      addButton: addButton,
      render: render,
      settle: settle,
      hasSpark: hasSpark,
      sparkCell: sparkCell,
      /** Ids of the visuals on screen, in layout order. */
      drawn: function () {
        return layout.filter(function (id) { return cards[id] || (id === 'spark' && hasSpark()); });
      },
    };
  }

  window.StonksVisuals = {
    create: create,
    DEFAULT_LAYOUT: DEFAULT_LAYOUT,
    // Pure helpers, for the unit tests.
    moved: moved,
    changed: changed,
    reconcile: reconcile,
    squarify: squarify,
    ticks: ticks,
    axisLabels: axisLabels,
    labelIndexes: labelIndexes,
    nextMark: nextMark,
    textWidth: textWidth,
    slicePath: slicePath,
    fit: fit,
  };
})();
