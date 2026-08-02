# Self-Serve Visualizer

Created by Anmol using Code Assist.

Upload a CSV or Excel file, pick the columns you care about, and build a dashboard
one chart at a time. Every chart on the canvas shares a single crossfilter index,
so clicking a slice, bar, tile or marker filters **all** of the others at once.

## Running it

```bash
./.venv/bin/pip install -r requirements.txt
./.venv/bin/python app.py
```

Then open <http://127.0.0.1:5000>.

## How it works

Flask parses the upload with pandas and hands the whole table back as JSON in one
response. It stores nothing — no temp files, no session state — because
crossfilter runs entirely in the browser and needs the full dataset there anyway.
A page refresh means re-uploading; dashboards last for the session.

Accepted files: `.csv`, `.tsv`, `.txt`, `.xlsx`, `.xlsm`, `.xls`, up to 100 MB.
Multi-sheet workbooks get a sheet picker in the column dialog.

Each column is typed as **number**, **date** or **string**. Dates are detected
even when they arrive as text, and are converted so they can drive a real time
axis.

### Charts

| Chart | Axis / grouping | Filters by |
|---|---|---|
| Pie | a category or date column, capped with an "Others" slice | clicking a slice |
| Bar | any column — text bars, or binned numbers/dates | clicking a bar, or brushing a numeric/date range |
| Line | a date or numeric column | brushing a range |
| Tree map | one or two levels of grouping | clicking a tile |
| Map | latitude + longitude columns, on OpenStreetMap tiles | clicking a marker, or the "filter to map view" toggle |

Measures are **record count**, **sum** or **average**. Min and max are not
offered on purpose: crossfilter reduce functions have to be reversible as rows
filter in and out, and a correct incremental min/max needs a maintained multiset
(what the `reductio` library exists for). The three provided are exactly
reversible.

Remove a chart with the `×` on its card — that clears its filter, so the
remaining charts widen back out.

### Implementation notes

- `dc@4.2.7` requires **d3 v6**, not v7. All libraries load from cdnjs.
- dc.js ships no treemap, so [`static/js/treemap-chart.js`](static/js/treemap-chart.js)
  builds one from `d3.treemap` on top of `dc.BaseMixin`. It is a real dc chart,
  registered in the chart registry, so it links like any built-in.
- The map is likewise a custom dc chart
  ([`static/js/map-chart.js`](static/js/map-chart.js)) wrapping Leaflet
  directly. The `dc.leaflet` plugin is not used: its current release pins d3 ^5,
  which conflicts with dc 4.2.7.
- crossfilter allows **32 dimensions** and each chart owns one, so the canvas is
  capped at 28 charts. They are not shared, because a crossfilter dimension does
  not filter itself — two charts on a shared dimension would silently stop
  filtering each other.
- The map needs internet for OSM tiles; the other four work offline once the CDN
  assets are cached.

## Layout

```
app.py                        Flask: one page route, one upload route
templates/index.html          page shell and the three modals
static/css/app.css            layout, theming (light + dark)
static/js/data.js             upload, type coercion, crossfilter, dimensions/groups
static/js/charts.js           pie / bar / line factories, legends, axes
static/js/treemap-chart.js    custom dc treemap
static/js/map-chart.js        custom dc Leaflet point map
static/js/app.js              upload flow, modals, the canvas of chart cards
```
