/* A Leaflet point map for dc.js.
 *
 * Subclasses dc.BaseMixin rather than using the dc.leaflet plugin: that
 * plugin's current release pins d3 ^5, which conflicts with dc 4.2.7's d3 ^6.
 *
 * The dimension key is "lat,lon". Two filtering modes are offered and only one
 * is ever active at a time -- dc's default filter handler cannot mix a plain
 * exact value with a predicate filter on the same chart:
 *   - click a marker        -> filterExact on that coordinate
 *   - "filter to map view"  -> a predicate filter over the current map bounds
 *
 * Note the map keeps showing every marker while its own filter is active: a
 * crossfilter dimension never filters itself. That is the usual dc behaviour
 * and it is what you want here -- you can still see where you are. */
'use strict';

var VizMap = (function () {

  var TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
  var TILE_ATTRIBUTION =
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  function parseKey(key) {
    var parts = String(key).split(',');
    var lat = +parts[0];
    var lon = +parts[1];
    if (!isFinite(lat) || !isFinite(lon)) return null;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return [lat, lon];
  }

  class LeafletPointChart extends dc.BaseMixin {

    constructor(parent, chartGroup) {
      super();

      this._map = null;
      this._markerLayer = null;
      this._mapContainer = null;
      this._hasFitBounds = false;
      this._markerCap = 5000;
      this._filterByView = false;
      this._valueFormat = function (value) { return String(value); };
      this._labelFor = function () { return ''; };
      this._onOverflow = function () {};

      var self = this;
      this._onMoveEnd = function () { self._applyViewFilter(); };

      this.anchor(parent, chartGroup);
    }

    markerCap(value) {
      if (!arguments.length) return this._markerCap;
      this._markerCap = value;
      return this;
    }

    valueFormat(fn) {
      if (!arguments.length) return this._valueFormat;
      this._valueFormat = fn;
      return this;
    }

    /* Tooltip text for a coordinate, supplied by the caller so the map does
       not need to know which column the user picked as a label. */
    labelFor(fn) {
      if (!arguments.length) return this._labelFor;
      this._labelFor = fn;
      return this;
    }

    onOverflow(fn) {
      if (!arguments.length) return this._onOverflow;
      this._onOverflow = fn;
      return this;
    }

    leafletMap() { return this._map; }

    /* ------------------------------------------------------ view filter --- */

    _boundsFilter(bounds) {
      return {
        filterType: 'MapBoundsFilter',
        isFiltered: function (key) {
          var latLng = parseKey(key);
          return latLng !== null && bounds.contains(L.latLng(latLng[0], latLng[1]));
        }
      };
    }

    _applyViewFilter() {
      if (!this._filterByView || !this._map) return;
      var self = this;
      dc.events.trigger(function () {
        self.replaceFilter(self._boundsFilter(self._map.getBounds()));
        self.redrawGroup();
      });
    }

    filterByView(enabled) {
      if (!arguments.length) return this._filterByView;
      this._filterByView = !!enabled;
      if (this._filterByView) {
        this._applyViewFilter();
      } else {
        this.filterAll();
        this.redrawGroup();
      }
      return this;
    }

    /* -------------------------------------------------------- rendering --- */

    _ensureMap() {
      if (this._map) return;

      this._mapContainer = this.root().append('div')
        .attr('class', 'leaflet-map')
        .style('width', '100%')
        .style('height', this.height() + 'px')
        .node();

      this._map = L.map(this._mapContainer, { preferCanvas: true, worldCopyJump: true })
        .setView([20, 0], 2);

      L.tileLayer(TILE_URL, { attribution: TILE_ATTRIBUTION, maxZoom: 18 }).addTo(this._map);
      this._markerLayer = L.layerGroup().addTo(this._map);
      this._map.on('moveend', this._onMoveEnd);

      // Leaflet measures its container on construction, and the card is often
      // not laid out yet at that point -- which leaves a grey box.
      var self = this;
      setTimeout(function () { if (self._map) self._map.invalidateSize(); }, 0);
    }

    invalidateSize() {
      if (!this._map) return this;
      d3.select(this._mapContainer).style('height', this.height() + 'px');
      this._map.invalidateSize();
      return this;
    }

    _drawMarkers() {
      var self = this;
      var bins = this.data().slice();
      bins.sort(function (a, b) {
        return d3.descending(self.valueAccessor()(a), self.valueAccessor()(b));
      });

      var overflow = Math.max(0, bins.length - this._markerCap);
      if (overflow > 0) bins = bins.slice(0, this._markerCap);
      this._onOverflow(overflow, bins.length);

      /* Sizing has two traps. If every coordinate carries the same value --
         the common "one row per point" case -- a scale over [0, max] hands
         every marker the maximum radius and the map turns into one blob. And
         a dense map needs smaller markers than a sparse one regardless. */
      var values = bins.map(function (bin) { return self.valueAccessor()(bin); });
      var maxValue = d3.max(values) || 1;
      var minValue = d3.min(values);
      var maxRadius = bins.length > 800 ? 8 : bins.length > 200 ? 12 : 20;
      var radius = minValue === maxValue
        ? function () { return Math.min(5, maxRadius); }
        : d3.scaleSqrt().domain([0, maxValue]).range([3, maxRadius]).clamp(true);

      var anyExactFilter = this.hasFilter() && !this._filterByView;

      // Leaflet's canvas renderer writes these straight to the 2d context, so
      // they must be resolved colours rather than var() references.
      var markerColor = VizData.cssVar('--series-1');
      var selectedColor = VizData.cssVar('--text-primary');

      this._markerLayer.clearLayers();

      var points = [];
      bins.forEach(function (bin) {
        var key = self.keyAccessor()(bin);
        var latLng = parseKey(key);
        if (!latLng) return;

        var value = self.valueAccessor()(bin);
        var selected = anyExactFilter && self.hasFilter(key);

        var marker = L.circleMarker(latLng, {
          radius: radius(value),
          // One hue: a marker encodes magnitude, not identity, so size and
          // opacity carry the signal and the colour stays constant.
          color: selected ? selectedColor : markerColor,
          weight: selected ? 2 : 1,
          opacity: anyExactFilter && !selected ? 0.35 : 0.9,
          fillColor: markerColor,
          fillOpacity: anyExactFilter && !selected ? 0.12 : 0.55
        });

        var label = self._labelFor(key);
        marker.bindTooltip(
          (label ? label + '<br>' : '') +
          latLng[0].toFixed(4) + ', ' + latLng[1].toFixed(4) + '<br>' +
          self._valueFormat(value)
        );

        marker.on('click', function () {
          if (self._filterByView) return;  // never mix the two filter kinds
          dc.events.trigger(function () {
            self.filter(key);
            self.redrawGroup();
          });
        });

        marker.addTo(self._markerLayer);
        points.push(latLng);
      });

      // Frame the data once, then leave the viewport alone: refitting on every
      // redraw would yank the map around while the user is filtering.
      if (!this._hasFitBounds && points.length) {
        this._map.fitBounds(L.latLngBounds(points).pad(0.15));
        this._hasFitBounds = true;
      }
    }

    _doRender() {
      this._ensureMap();
      this._drawMarkers();
      return this;
    }

    _doRedraw() {
      this._drawMarkers();
      return this;
    }

    destroyMap() {
      if (this._map) {
        this._map.off('moveend', this._onMoveEnd);
        this._map.remove();
        this._map = null;
      }
      return this;
    }
  }

  return {
    chart: function (parent, chartGroup) { return new LeafletPointChart(parent, chartGroup); },
    parseKey: parseKey
  };
})();
