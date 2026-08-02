/* A treemap for dc.js.
 *
 * dc.js ships no treemap, so this composes d3.treemap with dc's chart base.
 * dc 4 is class-based -- dc.BaseMixin is a class and dc.ColorMixin is a class
 * mixin -- so the chart is a subclass rather than a decorated object.
 *
 * Being a real dc chart is the point: it registers in the chart registry, so
 * it takes part in crossfilter linking exactly like the built-in charts.
 * Clicking a tile filters; other charts' filters arrive through _doRedraw. */
'use strict';

var VizTreemap = (function () {

  class TreemapChart extends dc.ColorMixin(dc.BaseMixin) {

    constructor(parent, chartGroup) {
      super();

      this._cap = 12;
      this._twoLevel = false;
      this._labelFormat = function (key) { return String(key); };
      this._valueFormat = function (value) { return String(value); };
      this._othersLabel = 'Others';
      this._renderedGroups = [];

      this.anchor(parent, chartGroup);
    }

    /* The top-level names actually drawn, in draw order. The legend reads this
       rather than the raw group, so it never names a category that the cap
       folded away into "Others". */
    renderedGroups() { return this._renderedGroups.slice(); }

    othersLabel() { return this._othersLabel; }

    cap(value) {
      if (!arguments.length) return this._cap;
      this._cap = value;
      return this;
    }

    twoLevel(value) {
      if (!arguments.length) return this._twoLevel;
      this._twoLevel = value;
      return this;
    }

    labelFormat(fn) {
      if (!arguments.length) return this._labelFormat;
      this._labelFormat = fn;
      return this;
    }

    valueFormat(fn) {
      if (!arguments.length) return this._valueFormat;
      this._valueFormat = fn;
      return this;
    }

    /* --------------------------------------------------------- data prep --- */

    /* Sort descending, keep the top `cap`, and roll the tail into one inert
       "Others" tile. Others is deliberately not clickable: it stands for a set
       of keys, and filtering to "everything else" is not what clicking a
       treemap tile means to anyone. */
    _rankedNodes() {
      var self = this;
      var bins = this.data().slice();
      bins.sort(function (a, b) {
        return d3.descending(self.valueAccessor()(a), self.valueAccessor()(b));
      });

      var kept = bins;
      var othersValue = 0;

      if (this._cap && bins.length > this._cap) {
        kept = bins.slice(0, this._cap);
        othersValue = d3.sum(bins.slice(this._cap), function (bin) {
          return self.valueAccessor()(bin);
        });
      }

      var nodes = kept.map(function (bin) {
        var key = self.keyAccessor()(bin);
        var parts = self._twoLevel ? VizData.splitPairKey(key) : null;
        return {
          key: key,
          parentName: parts ? parts[0] : null,
          leafName: parts ? parts[1] : String(key),
          value: self.valueAccessor()(bin),
          selectable: true
        };
      }).filter(function (node) { return node.value > 0; });

      if (othersValue > 0) {
        nodes.push({
          key: this._othersLabel,
          parentName: this._twoLevel ? this._othersLabel : null,
          leafName: this._othersLabel,
          value: othersValue,
          selectable: false
        });
      }

      return nodes;
    }

    _buildHierarchy(nodes) {
      if (!this._twoLevel) return { name: 'root', children: nodes };

      var groups = d3.group(nodes, function (node) { return node.parentName; });
      var children = [];
      groups.forEach(function (members, name) {
        children.push({ name: name, children: members });
      });
      return { name: 'root', children: children };
    }

    /* ---------------------------------------------------------- rendering --- */

    _doRender() {
      var self = this;
      this.resetSvg();

      var width = this.width();
      var height = this.height();
      var nodes = this._rankedNodes();

      this._renderedGroups = [];
      nodes.forEach(function (node) {
        var name = node.parentName === null ? node.leafName : node.parentName;
        if (self._renderedGroups.indexOf(name) === -1) self._renderedGroups.push(name);
      });

      if (!nodes.length) {
        this.svg().append('text')
          .attr('x', width / 2)
          .attr('y', height / 2)
          .attr('text-anchor', 'middle')
          .attr('fill', VizData.cssVar('--text-muted'))
          .text('No data for the current filters');
        return this;
      }

      var root = d3.hierarchy(this._buildHierarchy(nodes))
        .sum(function (node) { return node.children ? 0 : node.value; })
        .sort(function (a, b) { return b.value - a.value; });

      d3.treemap()
        .size([width, height])
        .paddingInner(2)
        .paddingTop(this._twoLevel ? 15 : 0)
        .round(true)(root);

      var anyFilter = this.hasFilter();
      var surface = VizData.cssVar('--surface-1');

      if (this._twoLevel) {
        this.svg().selectAll('text.treemap-parent-label')
          .data(root.children || [])
          .enter()
          .append('text')
          .attr('class', 'treemap-parent-label')
          .attr('fill', VizData.cssVar('--text-secondary'))
          .attr('x', function (node) { return node.x0 + 1; })
          .attr('y', function (node) { return node.y0 + 11; })
          .text(function (node) {
            var available = node.x1 - node.x0;
            return available > 44 ? truncate(node.data.name, available / 6.2) : '';
          });
      }

      var tiles = this.svg().selectAll('g.treemap-tile')
        .data(root.leaves())
        .enter()
        .append('g')
        .attr('class', function (node) {
          if (!anyFilter || !node.data.selectable) return 'treemap-tile';
          return self.hasFilter(node.data.key) ? 'treemap-tile selected' : 'treemap-tile deselected';
        })
        .attr('transform', function (node) { return 'translate(' + node.x0 + ',' + node.y0 + ')'; });

      tiles.append('rect')
        .attr('width', function (node) { return Math.max(0, node.x1 - node.x0); })
        .attr('height', function (node) { return Math.max(0, node.y1 - node.y0); })
        .attr('rx', 3)
        .attr('fill', function (node) {
          if (!node.data.selectable) return VizData.cssVar('--series-other');
          // Colour by the top-level group so one parent's children read as a
          // block; the in-tile labels carry identity, never colour alone.
          return self.getColor({ key: self._twoLevel ? node.data.parentName : node.data.key });
        })
        .style('cursor', function (node) { return node.data.selectable ? 'pointer' : 'default'; })
        .on('click', function (event, node) {
          if (node.data.selectable) self.onClick({ key: node.data.key, value: node.data.value });
        });

      tiles.append('title').text(function (node) {
        var label = self._twoLevel
          ? self._labelFormat(node.data.parentName) + ' > ' + node.data.leafName
          : self._labelFormat(node.data.key);
        return label + '\n' + self._valueFormat(node.data.value);
      });

      // Label only where a label actually fits; a clipped half-word is noise.
      var labelled = tiles.filter(function (node) {
        return (node.x1 - node.x0) > 46 && (node.y1 - node.y0) > 26;
      });

      labelled.append('text')
        .attr('x', 6)
        .attr('y', 15)
        .attr('fill', surface)
        .style('font-weight', '600')
        .text(function (node) { return truncate(node.data.leafName, (node.x1 - node.x0 - 12) / 6.2); });

      labelled.filter(function (node) { return (node.y1 - node.y0) > 40; })
        .append('text')
        .attr('x', 6)
        .attr('y', 30)
        .attr('fill', surface)
        .style('opacity', 0.85)
        .text(function (node) { return self._valueFormat(node.data.value); });

      return this;
    }

    _doRedraw() {
      // Cheap at these capped tile counts, and a partial update of a treemap
      // layout is not meaningfully cheaper than a full one.
      return this._doRender();
    }
  }

  function truncate(text, maxChars) {
    var value = String(text);
    var limit = Math.floor(maxChars);
    if (limit < 2) return '';
    return value.length > limit ? value.slice(0, Math.max(1, limit - 1)) + '…' : value;
  }

  return {
    chart: function (parent, chartGroup) { return new TreemapChart(parent, chartGroup); }
  };
})();
