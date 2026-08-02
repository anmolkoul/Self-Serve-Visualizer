/* Chart factories. Every chart built here shares the one crossfilter instance
   and registers in dc's default chart group, which is what links them: a
   filter set on any chart triggers redrawGroup() and every other chart
   re-reads its group. */
'use strict';

var VizCharts = (function () {

  var MARGINS = { top: 10, right: 20, bottom: 42, left: 58 };
  var ROTATED_BOTTOM = 88;

  function columnFor(name) {
    var cols = VizData.columns();
    for (var i = 0; i < cols.length; i++) {
      if (cols[i].name === name) return cols[i];
    }
    return { name: name, type: 'string' };
  }

  function measureLabel(spec) {
    var measure = spec.measure || {};
    if (measure.kind === 'sum') return 'Sum of ' + measure.field;
    if (measure.kind === 'average') return 'Average of ' + measure.field;
    return 'Record count';
  }

  /* Human-readable strapline under the chart title, so the axes do not have to
     carry a wordy label. */
  function subtitleFor(spec) {
    if (spec.type === 'map') return measureLabel(spec) + ' by location';
    if (spec.type === 'treemap' && spec.column2) {
      return measureLabel(spec) + ' by ' + spec.column + ' › ' + spec.column2;
    }
    return measureLabel(spec) + ' by ' + spec.column;
  }

  function dateBin(spec) {
    return VizData.DATE_BINS[spec.dateBin] || VizData.DATE_BINS.month;
  }

  function keyLabeller(column, spec) {
    return function (key) { return VizData.formatKey(column, key, spec); };
  }

  /* ------------------------------------------------------------- legend --- */

  /* An HTML legend rather than dc.legend(): it wraps, it inherits the page's
     text tokens, and it does not have to be positioned inside the SVG. */
  function attachLegend(chart, host, colorOf, labelOf) {
    var legend = d3.select(host).append('div').attr('class', 'chart-legend');

    function refresh() {
      var items = chart.data();
      var rows = legend.selectAll('div.chart-legend-item').data(items, function (d) { return d.key; });
      rows.exit().remove();

      var entered = rows.enter().append('div').attr('class', 'chart-legend-item');
      entered.append('span').attr('class', 'chart-legend-swatch');
      entered.append('span').attr('class', 'chart-legend-label');

      var merged = entered.merge(rows);
      merged.select('.chart-legend-swatch')
        .style('background', function (d) { return colorOf(d); });
      merged.select('.chart-legend-label')
        .text(function (d) { return labelOf(d.key); });
    }

    chart.on('renderlet.legend', refresh);
    return refresh;
  }

  /* --------------------------------------------------------------- pie --- */

  function buildPie(spec, el) {
    var column = columnFor(spec.column);
    var dimension = VizData.makeDimension(VizData.keyAccessor(column, spec));
    var measure = VizData.makeMeasure(dimension, spec.measure);
    var group = VizData.cleanGroup(measure.group, measure.valueOf);
    var label = keyLabeller(column, spec);

    var chart = dc.pieChart(el);
    var colors = d3.scaleOrdinal().range(VizData.seriesColors().concat([VizData.cssVar('--series-other')]));

    chart
      .dimension(dimension)
      .group(group)
      .cap(spec.cap || 8)
      .othersLabel('Others')
      // Sort slices largest first so the cap keeps the meaningful categories.
      .ordering(function (d) { return -d.value; })
      .colors(colors)
      .colorAccessor(function (d) { return d.key; })
      .externalRadiusPadding(18)
      .label(function (d) { return label(d.key); })
      .renderLabel(true)
      .title(function (d) { return label(d.key) + '\n' + VizData.formatNumber(d.value); })
      .transitionDuration(250);

    attachLegend(chart, el.parentNode, function (d) { return colors(d.key); }, label);

    return {
      chart: chart,
      dimension: dimension,
      resize: function (width, height) {
        chart.width(width).height(height)
          .radius(Math.min(width, height) / 2 - 6)
          .innerRadius(Math.min(width, height) / 6);
      }
    };
  }

  /* ------------------------------------------------- bar / line shared --- */

  function configureXAxis(chart, column, spec, group) {
    if (column.type === 'date') {
      var bin = dateBin(spec);
      var extent = VizData.extentOf(column.name);
      var start = bin.interval.floor(extent[0] || new Date());
      var end = bin.interval.offset(bin.interval.floor(extent[1] || new Date()), 1);
      chart.x(d3.scaleTime().domain([start, end]))
        .xUnits(function (from, to) { return bin.interval.range(from, to); });
      // Left to itself a time axis emits a tick per bin, which runs the labels
      // into each other; the count is re-derived from width on resize.
      chart.xAxis().tickFormat(bin.format).ticks(6);
      return { ordinal: false };
    }

    if (column.type === 'number') {
      var width = +spec.binWidth;
      var range = VizData.extentOf(column.name);
      var low = isFinite(range[0]) ? range[0] : 0;
      var high = isFinite(range[1]) ? range[1] : 1;
      if (!isFinite(width) || width <= 0) width = (high - low) / 20 || 1;
      chart.x(d3.scaleLinear().domain([Math.floor(low / width) * width, Math.floor(high / width) * width + width]))
        .xUnits(dc.units.fp.precision(width));
      chart.xAxis().tickFormat(VizData.formatNumber).ticks(7);
      return { ordinal: false };
    }

    // Ordinal: pin the domain from the whole dataset so bars keep their slot
    // while other charts filter, and cap it so the axis stays legible.
    var categories = VizData.topStringKeys(column.name, spec.measure, spec.cap || 20);
    chart.x(d3.scaleBand().domain(categories)).xUnits(dc.units.ordinal);
    return { ordinal: true, categories: categories };
  }

  /* Long category labels overlap at almost any width; tilt them once the axis
     is rendered. */
  function tiltOrdinalLabels(chart) {
    chart.on('renderlet.tilt', function (c) {
      c.selectAll('g.x text')
        .attr('transform', 'translate(-8,4) rotate(-35)')
        .style('text-anchor', 'end');
    });
  }

  function buildBar(spec, el) {
    var column = columnFor(spec.column);
    var dimension = VizData.makeDimension(VizData.keyAccessor(column, spec));
    var measure = VizData.makeMeasure(dimension, spec.measure);
    var group = VizData.cleanGroup(measure.group, measure.valueOf);
    var label = keyLabeller(column, spec);

    var chart = dc.barChart(el);
    chart
      .dimension(dimension)
      .group(group)
      .margins(Object.assign({}, MARGINS))
      .colors(d3.scaleOrdinal().range([VizData.cssVar('--series-1')]))
      .elasticY(true)
      .renderHorizontalGridLines(true)
      .barPadding(0.15)
      .outerPadding(0.3)
      .gap(2)
      .title(function (d) { return label(d.key) + '\n' + VizData.formatNumber(d.value); })
      .transitionDuration(250);

    var axis = configureXAxis(chart, column, spec, group);
    chart.yAxis().tickFormat(VizData.formatNumber);

    if (axis.ordinal) {
      // Ordinal bars filter by click; a brush over a band scale is meaningless.
      chart.brushOn(false);
      chart.margins().bottom = ROTATED_BOTTOM;
      tiltOrdinalLabels(chart);
    } else {
      chart.brushOn(true).centerBar(false);
    }

    // dc draws square bars; round the data end so the marks read as marks.
    chart.on('renderlet.round', function (c) {
      c.selectAll('rect.bar').attr('rx', 3).attr('ry', 3);
    });

    return {
      chart: chart,
      dimension: dimension,
      resize: function (width, height) {
        chart.width(width).height(height);
        if (!axis.ordinal) chart.xAxis().ticks(tickCount(width));
      }
    };
  }

  /* Roughly one tick per 110px of plot, so labels never collide. */
  function tickCount(width) {
    return Math.max(3, Math.floor((width - MARGINS.left - MARGINS.right) / 110));
  }

  function buildLine(spec, el) {
    var column = columnFor(spec.column);
    var dimension = VizData.makeDimension(VizData.keyAccessor(column, spec));
    var measure = VizData.makeMeasure(dimension, spec.measure);
    var group = VizData.cleanGroup(measure.group, measure.valueOf);
    var label = keyLabeller(column, spec);

    var chart = dc.lineChart(el);
    chart
      .dimension(dimension)
      .group(group)
      .margins(Object.assign({}, MARGINS))
      .colors(d3.scaleOrdinal().range([VizData.cssVar('--series-1')]))
      .elasticY(true)
      .renderHorizontalGridLines(true)
      .renderArea(false)
      .curve(d3.curveMonotoneX)
      .renderDataPoints({ radius: 4, fillOpacity: 1, strokeOpacity: 1 })
      .brushOn(true)
      .clipPadding(10)
      .title(function (d) { return label(d.key) + '\n' + VizData.formatNumber(d.value); })
      .transitionDuration(250);

    configureXAxis(chart, column, spec, group);
    chart.yAxis().tickFormat(VizData.formatNumber);

    return {
      chart: chart,
      dimension: dimension,
      resize: function (width, height) {
        chart.width(width).height(height);
        chart.xAxis().ticks(tickCount(width));
      }
    };
  }

  /* ----------------------------------------------------------- treemap --- */

  function buildTreemap(spec, el) {
    var column = columnFor(spec.column);
    var child = spec.column2 ? columnFor(spec.column2) : null;

    var accessor = child
      ? VizData.pairKeyAccessor(column, child)
      : VizData.keyAccessor(column, spec);

    var dimension = VizData.makeDimension(accessor);
    var measure = VizData.makeMeasure(dimension, spec.measure);
    var group = VizData.cleanGroup(measure.group, measure.valueOf);

    var chart = VizTreemap.chart(el);
    var colors = d3.scaleOrdinal().range(VizData.seriesColors());

    chart
      .dimension(dimension)
      .group(group)
      .cap(spec.cap || 12)
      .twoLevel(!!child)
      .colors(colors)
      .colorAccessor(function (d) { return d.key; })
      .labelFormat(function (key) { return String(key); })
      .valueFormat(VizData.formatNumber)
      // No transitions here -- the layout is rebuilt wholesale. Leaving dc's
      // default 750ms would defer every renderlet behind an SVG transition
      // that the next re-render interrupts, so the legend could never appear.
      .transitionDuration(0);

    if (child) {
      attachLegendForTreemap(chart, el.parentNode, colors);
    }

    return {
      chart: chart,
      dimension: dimension,
      resize: function (width, height) { chart.width(width).height(height); }
    };
  }

  /* Two-level treemaps colour by parent, so the legend names the parents. */
  function attachLegendForTreemap(chart, host, colors) {
    var legend = d3.select(host).append('div').attr('class', 'chart-legend');

    chart.on('renderlet.legend', function () {
      var parents = chart.renderedGroups();

      var rows = legend.selectAll('div.chart-legend-item').data(parents, function (d) { return d; });
      rows.exit().remove();
      var entered = rows.enter().append('div').attr('class', 'chart-legend-item');
      entered.append('span').attr('class', 'chart-legend-swatch');
      entered.append('span').attr('class', 'chart-legend-label');

      var merged = entered.merge(rows);
      merged.select('.chart-legend-swatch').style('background', function (d) {
        return d === chart.othersLabel() ? VizData.cssVar('--series-other') : colors(d);
      });
      merged.select('.chart-legend-label').text(function (d) { return d; });
    });
  }

  /* --------------------------------------------------------------- map --- */

  function buildMap(spec, el, hooks) {
    var latName = spec.latColumn;
    var lonName = spec.lonColumn;

    var accessor = function (row) {
      var lat = row[latName];
      var lon = row[lonName];
      if (lat === null || lon === null) return null;
      return lat + ',' + lon;
    };

    var dimension = VizData.makeDimension(accessor);
    var measure = VizData.makeMeasure(dimension, spec.measure);
    var group = VizData.cleanGroup(measure.group, measure.valueOf);

    // Tooltip labels: first record seen at each coordinate wins.
    var labels = {};
    if (spec.labelColumn) {
      dimension.top(Infinity).forEach(function (row) {
        var key = accessor(row);
        if (key !== null && !(key in labels)) labels[key] = String(row[spec.labelColumn]);
      });
    }

    var chart = VizMap.chart(el);
    chart
      .dimension(dimension)
      .group(group)
      .valueFormat(function (value) { return measure.label + ': ' + VizData.formatNumber(value); })
      .labelFor(function (key) { return labels[key] || ''; })
      .onOverflow(hooks && hooks.onOverflow ? hooks.onOverflow : function () {})
      // Leaflet owns the animation; dc's transition would only delay renderlets.
      .transitionDuration(0);

    return {
      chart: chart,
      dimension: dimension,
      isMap: true,
      resize: function (width, height) { chart.width(width).height(height).invalidateSize(); },
      destroy: function () { chart.destroyMap(); }
    };
  }

  /* ------------------------------------------------------------ factory --- */

  var BUILDERS = { pie: buildPie, bar: buildBar, line: buildLine, treemap: buildTreemap, map: buildMap };

  function create(spec, el, hooks) {
    var builder = BUILDERS[spec.type];
    if (!builder) throw new Error('Unknown chart type: ' + spec.type);
    var handle = builder(spec, el, hooks);
    handle.spec = spec;
    handle.subtitle = subtitleFor(spec);
    return handle;
  }

  return { create: create, subtitleFor: subtitleFor, measureLabel: measureLabel };
})();
