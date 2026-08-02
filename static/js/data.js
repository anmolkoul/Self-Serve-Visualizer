/* Data layer: upload, type coercion, the single shared crossfilter instance,
   and the dimension/group helpers every chart is built from. */
'use strict';

var VizData = (function () {

  // crossfilter2 hard-caps at 32 dimensions. Each chart owns exactly one --
  // sharing them would be cheaper, but a crossfilter dimension does not filter
  // itself, so two charts on a shared dimension would silently stop filtering
  // each other. Headroom is left for the dataCount groupAll.
  var MAX_DIMENSIONS = 28;

  var BLANK = '(blank)';

  var state = {
    columns: [],      // [{name, type}] for the columns the user kept
    allColumns: [],   // everything the file had
    rows: [],         // raw rows straight from the server (for the preview)
    records: [],      // coerced rows currently indexed
    filename: '',
    sheets: [],
    activeSheet: null,
    ndx: null,
    groupAll: null,
    dimensionCount: 0
  };

  var DATE_BINS = {
    day: { label: 'Day', interval: d3.timeDay, format: d3.timeFormat('%d %b %Y') },
    week: { label: 'Week', interval: d3.timeWeek, format: d3.timeFormat('%d %b %Y') },
    month: { label: 'Month', interval: d3.timeMonth, format: d3.timeFormat('%b %Y') },
    quarter: {
      label: 'Quarter',
      interval: d3.timeMonth.every(3),
      format: function (d) { return 'Q' + (Math.floor(d.getMonth() / 3) + 1) + ' ' + d.getFullYear(); }
    },
    year: { label: 'Year', interval: d3.timeYear, format: d3.timeFormat('%Y') }
  };

  /* ----------------------------------------------------------- upload --- */

  function upload(file, sheet) {
    var form = new FormData();
    form.append('file', file);
    if (sheet) form.append('sheet', sheet);

    return fetch('/api/upload', { method: 'POST', body: form }).then(function (response) {
      return response.json().catch(function () {
        throw new Error('The server returned an unreadable response (HTTP ' + response.status + ').');
      }).then(function (payload) {
        if (!response.ok) throw new Error(payload.error || 'Upload failed.');
        return payload;
      });
    });
  }

  /* ------------------------------------------------- crossfilter build --- */

  function coerce(value, type) {
    if (value === null || value === undefined || value === '') return null;
    if (type === 'number') {
      var n = +value;
      return isFinite(n) ? n : null;
    }
    if (type === 'date') {
      var d = new Date(value);
      return isNaN(d.getTime()) ? null : d;
    }
    return String(value);
  }

  /* Index the kept columns only. Anything the user deselected never reaches
     crossfilter, so it cannot show up in a chart later. */
  function build(payload, keptNames) {
    var kept = payload.columns.filter(function (col) { return keptNames.indexOf(col.name) !== -1; });

    var records = payload.rows.map(function (row) {
      var out = {};
      for (var i = 0; i < kept.length; i++) {
        out[kept[i].name] = coerce(row[kept[i].name], kept[i].type);
      }
      return out;
    });

    state.allColumns = payload.columns;
    state.columns = kept;
    state.rows = payload.rows;
    state.records = records;
    state.filename = payload.filename || '';
    state.sheets = payload.sheets || [];
    state.activeSheet = payload.active_sheet || null;
    state.ndx = crossfilter(records);
    state.groupAll = state.ndx.groupAll();
    state.dimensionCount = 0;

    return state;
  }

  function isLoaded() { return state.ndx !== null; }
  function crossfilterInstance() { return state.ndx; }
  function groupAll() { return state.groupAll; }
  function recordCount() { return state.records.length; }
  function columns() { return state.columns; }
  function meta() { return { filename: state.filename, sheets: state.sheets, activeSheet: state.activeSheet }; }

  function columnsOfType(types) {
    return state.columns.filter(function (col) { return types.indexOf(col.type) !== -1; });
  }

  function columnType(name) {
    for (var i = 0; i < state.columns.length; i++) {
      if (state.columns[i].name === name) return state.columns[i].type;
    }
    return 'string';
  }

  function extentOf(name) {
    return d3.extent(state.records, function (row) {
      var v = row[name];
      return v === null ? undefined : v;
    });
  }

  /* --------------------------------------------------- dimension slots --- */

  function dimensionsAvailable() { return MAX_DIMENSIONS - state.dimensionCount; }

  function makeDimension(accessor) {
    if (state.dimensionCount >= MAX_DIMENSIONS) {
      throw new Error(
        'This dashboard is at the limit of ' + MAX_DIMENSIONS + ' charts. ' +
        'Remove a chart before adding another.'
      );
    }
    state.dimensionCount += 1;
    return state.ndx.dimension(accessor);
  }

  function releaseDimension(dimension) {
    if (!dimension) return;
    dimension.filterAll();
    dimension.dispose();
    state.dimensionCount = Math.max(0, state.dimensionCount - 1);
  }

  /* ---------------------------------------------------------- accessors --- */

  /* Builds the key function for a dimension. Rows with a missing or unusable
     value key to null, and cleanGroup drops those bins from the chart -- the
     rows still count everywhere else, they just get no slot on the axis. */
  function keyAccessor(column, options) {
    var name = column.name;
    var opts = options || {};

    if (column.type === 'number') {
      var width = +opts.binWidth;
      if (!isFinite(width) || width <= 0) {
        return function (row) { return row[name] === null ? null : row[name]; };
      }
      return function (row) {
        var v = row[name];
        return v === null ? null : Math.floor(v / width) * width;
      };
    }

    if (column.type === 'date') {
      var bin = DATE_BINS[opts.dateBin] || DATE_BINS.month;
      return function (row) {
        var v = row[name];
        return v === null ? null : bin.interval.floor(v);
      };
    }

    return function (row) {
      var v = row[name];
      return v === null || v === '' ? BLANK : v;
    };
  }

  /* Two-level key for the treemap. Joined into a single string rather than
     kept as an array so crossfilter's filterExact and dc's hasFilter both
     compare it as a plain scalar; the treemap splits it back apart. The
     separator is ASCII unit-separator, which never occurs in real cell text. */
  var PAIR_SEPARATOR = String.fromCharCode(31);

  function pairKeyAccessor(parentColumn, childColumn) {
    var outer = keyAccessor(parentColumn, {});
    var inner = keyAccessor(childColumn, {});
    return function (row) {
      return String(outer(row)) + PAIR_SEPARATOR + String(inner(row));
    };
  }

  function splitPairKey(key) { return String(key).split(PAIR_SEPARATOR); }

  function formatKey(column, key, options) {
    if (key === null || key === undefined) return BLANK;
    if (column.type === 'date') {
      var bin = DATE_BINS[(options || {}).dateBin] || DATE_BINS.month;
      return bin.format(key);
    }
    if (column.type === 'number' && typeof key === 'number') {
      var width = +(options || {}).binWidth;
      if (isFinite(width) && width > 0) {
        return formatNumber(key) + '–' + formatNumber(key + width);
      }
      return formatNumber(key);
    }
    return String(key);
  }

  /* ------------------------------------------------------------ measures --- */

  /* Count / Sum / Average only. A correct reduceRemove for min or max needs a
     maintained multiset (reductio's job); the three here are exactly
     reversible, which is what crossfilter requires. */
  function makeMeasure(dimension, spec) {
    var kind = spec && spec.kind ? spec.kind : 'count';
    var field = spec && spec.field ? spec.field : null;

    if (kind === 'sum' && field) {
      return {
        group: dimension.group().reduceSum(function (row) {
          var v = row[field];
          return v === null ? 0 : +v || 0;
        }),
        valueAccessor: function (d) { return d.value; },
        valueOf: function (d) { return d.value; },
        label: 'Sum of ' + field
      };
    }

    if (kind === 'average' && field) {
      return {
        group: dimension.group().reduce(
          function (acc, row) {
            var v = row[field];
            if (v !== null && isFinite(+v)) { acc.count += 1; acc.sum += +v; }
            return acc;
          },
          function (acc, row) {
            var v = row[field];
            if (v !== null && isFinite(+v)) { acc.count -= 1; acc.sum -= +v; }
            return acc;
          },
          function () { return { count: 0, sum: 0 }; }
        ),
        valueAccessor: function (d) { return d.value.count ? d.value.sum / d.value.count : 0; },
        valueOf: function (d) { return d.value.count ? d.value.sum / d.value.count : 0; },
        label: 'Average of ' + field
      };
    }

    return {
      group: dimension.group().reduceCount(),
      valueAccessor: function (d) { return d.value; },
      valueOf: function (d) { return d.value; },
      label: 'Record count'
    };
  }

  function isUsableKey(key) {
    if (key === null || key === undefined) return false;
    if (typeof key === 'number') return isFinite(key);
    if (key instanceof Date) return !isNaN(key.getTime());
    if (Array.isArray(key)) return key.every(isUsableKey);
    return true;
  }

  /* A "fake group" in dc terms: same read interface, adjusted contents. It
     does two jobs.

     1. Drops bins with no usable key, and bins other charts' filters have
        emptied, so stale categories do not linger on an axis.
     2. Projects value down to a plain number. Average reduces to a
        {count, sum} accumulator, and dc's capMixin builds its "Others" bin as
        a raw sum -- so without flattening here, cap + average would produce a
        bin the valueAccessor cannot read. Flattened, every chart can use dc's
        default valueAccessor. */
  function project(bins, valueOf) {
    var candidates = [];
    var largest = 0;

    for (var i = 0; i < bins.length; i++) {
      if (!isUsableKey(bins[i].key)) continue;
      var value = valueOf(bins[i]);
      if (!isFinite(value)) continue;
      candidates.push({ key: bins[i].key, value: value });
      if (Math.abs(value) > largest) largest = Math.abs(value);
    }

    /* Not `value === 0`. reduceSum accumulates by adding on filter-in and
       subtracting on filter-out, so a group whose rows have all been filtered
       away lands on a float residue (1e-10, say) rather than exactly zero.
       Testing against zero leaves those ghost bins in, where they show up as
       invisible slivers and as phantom entries in legends and axes. */
    var epsilon = largest * 1e-9;
    return candidates.filter(function (bin) { return Math.abs(bin.value) > epsilon; });
  }

  function cleanGroup(source, valueOf) {
    return {
      all: function () { return project(source.all(), valueOf); },
      top: function (n) {
        var bins = project(source.all(), valueOf);
        bins.sort(function (a, b) { return d3.descending(a.value, b.value); });
        return bins.slice(0, n);
      },
      size: function () { return project(source.all(), valueOf).length; },
      order: function () { return this; },
      orderNatural: function () { return this; }
    };
  }

  /* Distinct values of a text column ranked by the chosen measure, computed
     over every record rather than the filtered view. Charts use this to pin a
     stable category axis: an axis recomputed under filtering makes bars jump
     between positions as you click around. */
  function topStringKeys(columnName, measureSpec, limit) {
    var kind = (measureSpec && measureSpec.kind) || 'count';
    var field = measureSpec && measureSpec.field;
    var totals = new Map();

    for (var i = 0; i < state.records.length; i++) {
      var row = state.records[i];
      var raw = row[columnName];
      var key = raw === null || raw === '' ? BLANK : String(raw);
      var entry = totals.get(key);
      if (!entry) { entry = { count: 0, sum: 0 }; totals.set(key, entry); }
      entry.count += 1;
      if (field) {
        var v = row[field];
        if (v !== null && isFinite(+v)) entry.sum += +v;
      }
    }

    var ranked = [];
    totals.forEach(function (entry, key) {
      var value = kind === 'count' ? entry.count
        : kind === 'average' ? (entry.count ? entry.sum / entry.count : 0)
          : entry.sum;
      ranked.push({ key: key, value: value });
    });

    ranked.sort(function (a, b) { return d3.descending(a.value, b.value); });
    return (limit && limit > 0 ? ranked.slice(0, limit) : ranked).map(function (d) { return d.key; });
  }

  /* ----------------------------------------------------------- theme --- */

  /* Resolve a CSS custom property to a concrete colour. Needed because SVG
     presentation attributes and Leaflet's canvas renderer both ignore var(). */
  var cssVarCache = {};

  function cssVar(name) {
    if (!(name in cssVarCache)) {
      cssVarCache[name] = getComputedStyle(document.documentElement)
        .getPropertyValue(name).trim() || '#2a78d6';
    }
    return cssVarCache[name];
  }

  function seriesColors() {
    var colors = [];
    for (var i = 1; i <= 8; i++) colors.push(cssVar('--series-' + i));
    return colors;
  }

  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
      cssVarCache = {};
    });
  }

  /* ----------------------------------------------------------- formatting --- */

  var siFormat = d3.format('.3~s');
  var plainFormat = d3.format(',.4~f');

  function formatNumber(value) {
    if (value === null || value === undefined || !isFinite(value)) return '—';
    var magnitude = Math.abs(value);
    if (magnitude !== 0 && (magnitude >= 1e6 || magnitude < 1e-3)) return siFormat(value);
    return plainFormat(value);
  }

  return {
    BLANK: BLANK,
    DATE_BINS: DATE_BINS,
    MAX_DIMENSIONS: MAX_DIMENSIONS,
    upload: upload,
    build: build,
    isLoaded: isLoaded,
    crossfilter: crossfilterInstance,
    groupAll: groupAll,
    recordCount: recordCount,
    columns: columns,
    columnsOfType: columnsOfType,
    columnType: columnType,
    extentOf: extentOf,
    meta: meta,
    dimensionsAvailable: dimensionsAvailable,
    makeDimension: makeDimension,
    releaseDimension: releaseDimension,
    keyAccessor: keyAccessor,
    pairKeyAccessor: pairKeyAccessor,
    splitPairKey: splitPairKey,
    formatKey: formatKey,
    makeMeasure: makeMeasure,
    cleanGroup: cleanGroup,
    topStringKeys: topStringKeys,
    cssVar: cssVar,
    seriesColors: seriesColors,
    formatNumber: formatNumber
  };
})();
