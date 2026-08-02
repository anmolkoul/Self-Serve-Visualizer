/* Orchestration: upload flow, column selection, the chart-building modals and
   the canvas of chart cards. */
'use strict';

(function () {

  var DEFAULT_HEIGHT = 300;
  var TALL_HEIGHT = 360;

  var el = {
    uploadBtn: document.getElementById('upload-btn'),
    emptyUploadBtn: document.getElementById('empty-upload-btn'),
    fileInput: document.getElementById('file-input'),
    emptyState: document.getElementById('empty-state'),
    grid: document.getElementById('chart-grid'),
    canvasActions: document.getElementById('canvas-actions'),
    createBtn: document.getElementById('create-visual-btn'),
    headerStatus: document.getElementById('header-status'),
    recordCount: document.getElementById('record-count'),
    fileName: document.getElementById('file-name'),
    resetFilters: document.getElementById('reset-filters'),

    columnsModal: document.getElementById('columns-modal'),
    columnsHint: document.getElementById('columns-hint'),
    columnsCount: document.getElementById('columns-count'),
    previewTable: document.getElementById('preview-table'),
    sheetPicker: document.getElementById('sheet-picker'),
    sheetSelect: document.getElementById('sheet-select'),
    selectAllCols: document.getElementById('select-all-cols'),
    selectNoCols: document.getElementById('select-no-cols'),
    columnsContinue: document.getElementById('columns-continue'),

    typeModal: document.getElementById('type-modal'),
    configModal: document.getElementById('config-modal'),
    configTitle: document.getElementById('config-modal-title'),
    configForm: document.getElementById('config-form'),
    configError: document.getElementById('config-error'),
    configNote: document.getElementById('config-note'),
    configDone: document.getElementById('config-done'),
    configBack: document.getElementById('config-back'),

    toast: document.getElementById('toast'),
    loader: document.getElementById('loader'),
    loaderText: document.getElementById('loader-text')
  };

  var charts = [];          // one entry per card on the canvas
  var chartSeq = 0;
  var dataCount = null;
  var pendingFile = null;   // held so a sheet switch can re-post the same file
  var pendingPayload = null;
  var pendingType = null;
  var titleEdited = false;
  var toastTimer = null;

  /* ------------------------------------------------------------- chrome --- */

  function showLoader(text) {
    el.loaderText.textContent = text || 'Working…';
    el.loader.hidden = false;
  }

  function hideLoader() { el.loader.hidden = true; }

  function toast(message, isError) {
    el.toast.textContent = message;
    el.toast.classList.toggle('is-error', !!isError);
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, isError ? 6000 : 3500);
  }

  function openModal(modal) { modal.hidden = false; }
  function closeModal(modal) { modal.hidden = true; }

  document.querySelectorAll('[data-close]').forEach(function (button) {
    button.addEventListener('click', function () {
      closeModal(button.closest('.modal-backdrop'));
    });
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    document.querySelectorAll('.modal-backdrop:not([hidden])').forEach(closeModal);
  });

  document.querySelectorAll('.modal-backdrop').forEach(function (backdrop) {
    backdrop.addEventListener('mousedown', function (event) {
      if (event.target === backdrop) closeModal(backdrop);
    });
  });

  /* ------------------------------------------------------------- upload --- */

  function pickFile() { el.fileInput.click(); }

  el.uploadBtn.addEventListener('click', pickFile);
  el.emptyUploadBtn.addEventListener('click', pickFile);

  el.fileInput.addEventListener('change', function () {
    var file = el.fileInput.files && el.fileInput.files[0];
    if (!file) return;
    pendingFile = file;
    loadFile(file, null);
    el.fileInput.value = '';  // let the same file be picked again later
  });

  function loadFile(file, sheet) {
    showLoader('Reading ' + file.name + '…');
    VizData.upload(file, sheet)
      .then(function (payload) {
        pendingPayload = payload;
        renderColumnsModal(payload);
        openModal(el.columnsModal);
      })
      .catch(function (error) { toast(error.message, true); })
      .then(hideLoader, hideLoader);
  }

  el.sheetSelect.addEventListener('change', function () {
    if (pendingFile) loadFile(pendingFile, el.sheetSelect.value);
  });

  /* ----------------------------------------------------- column picking --- */

  function renderColumnsModal(payload) {
    var previewRows = payload.rows.slice(0, 10);

    el.columnsHint.textContent =
      payload.row_count.toLocaleString() + ' rows · ' + payload.columns.length +
      ' columns · showing the first ' + previewRows.length;

    if (payload.sheets && payload.sheets.length > 1) {
      el.sheetPicker.hidden = false;
      el.sheetSelect.innerHTML = '';
      payload.sheets.forEach(function (name) {
        var option = document.createElement('option');
        option.value = name;
        option.textContent = name;
        option.selected = name === payload.active_sheet;
        el.sheetSelect.appendChild(option);
      });
    } else {
      el.sheetPicker.hidden = true;
    }

    var table = el.previewTable;
    table.innerHTML = '';

    var headRow = document.createElement('tr');
    payload.columns.forEach(function (column) {
      var th = document.createElement('th');
      th.dataset.column = column.name;

      var label = document.createElement('label');
      label.className = 'col-head';

      var checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = true;
      checkbox.dataset.column = column.name;
      checkbox.addEventListener('change', syncColumnSelection);

      label.appendChild(checkbox);
      label.appendChild(document.createTextNode(column.name));

      var badge = document.createElement('span');
      badge.className = 'type-badge ' + column.type;
      badge.textContent = column.type;

      th.appendChild(label);
      th.appendChild(badge);
      headRow.appendChild(th);
    });
    table.appendChild(headRow);

    previewRows.forEach(function (row) {
      var tr = document.createElement('tr');
      payload.columns.forEach(function (column) {
        var td = document.createElement('td');
        td.dataset.column = column.name;
        var value = row[column.name];
        if (value === null || value === undefined || value === '') {
          td.textContent = 'null';
          td.className = 'null-cell';
        } else {
          var text = column.type === 'date' ? formatPreviewDate(value) : String(value);
          td.textContent = text;
          td.title = String(value);
        }
        tr.appendChild(td);
      });
      table.appendChild(tr);
    });

    syncColumnSelection();
  }

  /* Dates arrive as full ISO strings. Showing "2025-07-01T00:00:00.000" in a
     preview is noise, so drop a midnight time component. */
  var previewDay = d3.timeFormat('%Y-%m-%d');
  var previewInstant = d3.timeFormat('%Y-%m-%d %H:%M');

  function formatPreviewDate(value) {
    var date = new Date(value);
    if (isNaN(date.getTime())) return String(value);
    var isMidnight = date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0;
    return isMidnight ? previewDay(date) : previewInstant(date);
  }

  function selectedColumnNames() {
    return Array.prototype.map.call(
      el.previewTable.querySelectorAll('input[type="checkbox"]:checked'),
      function (input) { return input.dataset.column; }
    );
  }

  function syncColumnSelection() {
    var kept = selectedColumnNames();
    var keptSet = {};
    kept.forEach(function (name) { keptSet[name] = true; });

    el.previewTable.querySelectorAll('[data-column]').forEach(function (cell) {
      if (cell.tagName === 'INPUT') return;
      cell.classList.toggle('is-dropped', !keptSet[cell.dataset.column]);
    });

    el.columnsCount.textContent = kept.length + ' of ' +
      (pendingPayload ? pendingPayload.columns.length : 0) + ' columns kept';
    el.columnsContinue.disabled = kept.length === 0;
  }

  el.selectAllCols.addEventListener('click', function () { setAllColumns(true); });
  el.selectNoCols.addEventListener('click', function () { setAllColumns(false); });

  function setAllColumns(checked) {
    el.previewTable.querySelectorAll('input[type="checkbox"]').forEach(function (input) {
      input.checked = checked;
    });
    syncColumnSelection();
  }

  el.columnsContinue.addEventListener('click', function () {
    var kept = selectedColumnNames();
    if (!kept.length) return;

    showLoader('Indexing ' + pendingPayload.row_count.toLocaleString() + ' rows…');

    // Yield a frame so the loader paints before crossfilter blocks the thread.
    setTimeout(function () {
      try {
        clearCanvas();
        VizData.build(pendingPayload, kept);
        startDashboard();
        closeModal(el.columnsModal);
      } catch (error) {
        toast(error.message, true);
      }
      hideLoader();
    }, 16);
  });

  /* ---------------------------------------------------------- dashboard --- */

  function clearCanvas() {
    charts.slice().forEach(removeChart);
    if (dataCount) {
      dc.chartRegistry.deregister(dataCount);
      dataCount = null;
    }
    el.recordCount.innerHTML = '';
  }

  function startDashboard() {
    var meta = VizData.meta();

    el.emptyState.hidden = true;
    el.grid.hidden = false;
    el.canvasActions.hidden = false;
    el.headerStatus.hidden = false;
    el.resetFilters.hidden = false;

    el.fileName.textContent = meta.filename + (meta.activeSheet ? ' · ' + meta.activeSheet : '');

    dataCount = dc.dataCount('#record-count')
      .crossfilter(VizData.crossfilter())
      .groupAll(VizData.groupAll())
      .html({
        some: '<strong>%filter-count</strong> of %total-count records',
        all: '<strong>%total-count</strong> records'
      });
    dataCount.render();

    updateResetVisibility();
  }

  el.resetFilters.addEventListener('click', function () {
    charts.forEach(function (entry) {
      if (entry.handle.isMap && entry.viewToggle && entry.viewToggle.checked) {
        entry.viewToggle.checked = false;
        entry.handle.chart.filterByView(false);
      }
    });
    dc.filterAll();
    dc.redrawAll();
    updateResetVisibility();
  });

  function anyFilterActive() {
    return charts.some(function (entry) { return entry.handle.chart.hasFilter(); });
  }

  function updateResetVisibility() {
    el.resetFilters.disabled = !anyFilterActive();
  }

  /* ------------------------------------------------------- type picking --- */

  el.createBtn.addEventListener('click', function () {
    if (VizData.dimensionsAvailable() <= 0) {
      toast('This dashboard is at the ' + VizData.MAX_DIMENSIONS +
        ' chart limit that crossfilter allows. Remove a chart to add another.', true);
      return;
    }
    openModal(el.typeModal);
  });

  document.querySelectorAll('.type-tile').forEach(function (tile) {
    tile.addEventListener('click', function () {
      pendingType = tile.dataset.type;
      closeModal(el.typeModal);
      openConfig(pendingType);
    });
  });

  el.configBack.addEventListener('click', function () {
    closeModal(el.configModal);
    openModal(el.typeModal);
  });

  /* ------------------------------------------------------- config modal --- */

  var TYPE_NAMES = { pie: 'Pie chart', bar: 'Bar chart', line: 'Line chart', map: 'Map chart', treemap: 'Tree map' };

  function field(labelText, control, hint) {
    var wrapper = document.createElement('div');
    wrapper.className = 'field';

    var label = document.createElement('label');
    label.textContent = labelText;
    label.setAttribute('for', control.id);
    wrapper.appendChild(label);
    wrapper.appendChild(control);

    if (hint) {
      var note = document.createElement('span');
      note.className = 'field-hint';
      note.textContent = hint;
      wrapper.appendChild(note);
    }
    return wrapper;
  }

  function select(id, options, selectedValue) {
    var control = document.createElement('select');
    control.id = id;
    options.forEach(function (option) {
      var node = document.createElement('option');
      node.value = option.value;
      node.textContent = option.label;
      if (option.value === selectedValue) node.selected = true;
      control.appendChild(node);
    });
    return control;
  }

  function columnOptions(types, includeNone) {
    var options = includeNone ? [{ value: '', label: '— none —' }] : [];
    VizData.columnsOfType(types).forEach(function (column) {
      options.push({ value: column.name, label: column.name });
    });
    return options;
  }

  function openConfig(type) {
    el.configTitle.textContent = 'Configure ' + TYPE_NAMES[type].toLowerCase();
    el.configError.hidden = true;
    el.configNote.textContent = VizData.dimensionsAvailable() + ' chart slots left';
    titleEdited = false;

    var form = el.configForm;
    form.innerHTML = '';

    var titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.id = 'cfg-title';
    titleInput.placeholder = 'Chart title';
    titleInput.addEventListener('input', function () { titleEdited = true; });
    form.appendChild(field('Title', titleInput));

    if (type === 'map') {
      buildMapFields(form);
    } else {
      buildDimensionFields(form, type);
    }

    buildMeasureFields(form, type);
    syncConfigForm(type);
    openModal(el.configModal);
    titleInput.focus();
  }

  function buildDimensionFields(form, type) {
    var allowed = type === 'line' ? ['date', 'number']
      : type === 'bar' ? ['string', 'date', 'number']
        : ['string', 'date'];

    var labelText = type === 'pie' ? 'Category' : type === 'treemap' ? 'Group by' : 'X axis';
    var columnSelect = select('cfg-column', columnOptions(allowed));
    columnSelect.addEventListener('change', function () { syncConfigForm(type); });

    if (!columnSelect.options.length) {
      var warning = document.createElement('p');
      warning.className = 'field-hint';
      warning.textContent = 'No column in this dataset can be used here.';
      form.appendChild(warning);
    }
    form.appendChild(field(labelText, columnSelect));

    if (type === 'treemap') {
      var sub = select('cfg-column2', columnOptions(['string'], true));
      sub.addEventListener('change', function () { syncConfigForm(type); });
      form.appendChild(field('Sub-group by (optional)', sub, 'Adds a second level nested inside each group.'));
    }

    var binOptions = Object.keys(VizData.DATE_BINS).map(function (key) {
      return { value: key, label: VizData.DATE_BINS[key].label };
    });
    var dateBin = select('cfg-dateBin', binOptions, 'month');
    dateBin.addEventListener('change', function () { syncConfigForm(type); });
    var dateField = field('Group dates by', dateBin);
    dateField.id = 'cfg-dateBin-field';
    form.appendChild(dateField);

    var binWidth = document.createElement('input');
    binWidth.type = 'number';
    binWidth.id = 'cfg-binWidth';
    binWidth.min = '0';
    binWidth.step = 'any';
    var widthField = field('Bin width', binWidth, 'Numeric values are grouped into buckets this wide.');
    widthField.id = 'cfg-binWidth-field';
    form.appendChild(widthField);

    if (type !== 'line') {
      var cap = document.createElement('input');
      cap.type = 'number';
      cap.id = 'cfg-cap';
      cap.min = '2';
      cap.max = '30';
      cap.value = type === 'pie' ? '8' : type === 'treemap' ? '12' : '20';
      var capField = field(
        type === 'pie' ? 'Top slices' : type === 'treemap' ? 'Top tiles' : 'Top categories',
        cap,
        type === 'pie' ? 'Everything below the cut is folded into one "Others" slice.'
          : 'Keeps the chart legible when a column has many distinct values.'
      );
      capField.id = 'cfg-cap-field';
      form.appendChild(capField);
    }
  }

  function buildMapFields(form) {
    var numeric = columnOptions(['number']);

    var row = document.createElement('div');
    row.className = 'field-row';

    var lat = select('cfg-latColumn', numeric);
    var lon = select('cfg-lonColumn', numeric);
    if (numeric.length > 1) lon.selectedIndex = 1;

    row.appendChild(field('Latitude', lat));
    row.appendChild(field('Longitude', lon));
    form.appendChild(row);

    if (numeric.length < 2) {
      var warning = document.createElement('p');
      warning.className = 'field-hint';
      warning.textContent = 'A map needs two numeric columns holding latitude and longitude.';
      form.appendChild(warning);
    }

    var label = select('cfg-labelColumn', columnOptions(['string', 'number', 'date'], true));
    form.appendChild(field('Tooltip label (optional)', label, 'Shown when hovering a point.'));
  }

  function buildMeasureFields(form, type) {
    var numeric = VizData.columnsOfType(['number']);
    var options = [{ value: 'count', label: 'Record count' }];
    if (numeric.length) {
      options.push({ value: 'sum', label: 'Sum of…' });
      options.push({ value: 'average', label: 'Average of…' });
    }

    var kind = select('cfg-measureKind', options, 'count');
    kind.addEventListener('change', function () { syncConfigForm(type); });
    form.appendChild(field(
      type === 'map' ? 'Point size' : 'Measure',
      kind,
      'Min and max are not offered: crossfilter needs a reversible aggregate.'
    ));

    var fieldSelect = select('cfg-measureField', columnOptions(['number']));
    var wrapper = field('Value column', fieldSelect);
    wrapper.id = 'cfg-measureField-field';
    form.appendChild(wrapper);
  }

  function byId(id) { return document.getElementById(id); }

  function show(id, visible) {
    var node = byId(id);
    if (node) node.hidden = !visible;
  }

  /* Keeps dependent inputs in step with the column that is currently chosen:
     date columns get a granularity, numeric columns get a bin width, and the
     title stays auto-generated until the user types their own. */
  function syncConfigForm(type) {
    var columnSelect = byId('cfg-column');
    var columnType = columnSelect && columnSelect.value ? VizData.columnType(columnSelect.value) : null;

    show('cfg-dateBin-field', columnType === 'date');
    show('cfg-binWidth-field', columnType === 'number');
    // Pie and treemap always cap; a bar chart only needs one on a text axis,
    // where the category count is what runs away.
    show('cfg-cap-field', type === 'pie' || type === 'treemap' ||
      (type === 'bar' && columnType === 'string'));

    if (columnType === 'number') {
      var widthInput = byId('cfg-binWidth');
      if (widthInput && widthInput.dataset.forColumn !== columnSelect.value) {
        var extent = VizData.extentOf(columnSelect.value);
        var span = (extent[1] - extent[0]) || 1;
        widthInput.value = roundToNiceStep(span / 20);
        widthInput.dataset.forColumn = columnSelect.value;
      }
    }

    var kind = byId('cfg-measureKind');
    show('cfg-measureField-field', kind && kind.value !== 'count');

    if (!titleEdited) {
      var titleInput = byId('cfg-title');
      if (titleInput) titleInput.value = defaultTitle(type);
    }
  }

  function roundToNiceStep(value) {
    if (!isFinite(value) || value <= 0) return 1;
    var magnitude = Math.pow(10, Math.floor(Math.log10(value)));
    var normalised = value / magnitude;
    var snapped = normalised < 1.5 ? 1 : normalised < 3.5 ? 2 : normalised < 7.5 ? 5 : 10;
    return +(snapped * magnitude).toPrecision(4);
  }

  function readSpec(type) {
    var spec = { type: type, title: (byId('cfg-title').value || '').trim() };

    var kind = byId('cfg-measureKind').value;
    spec.measure = { kind: kind, field: kind === 'count' ? null : byId('cfg-measureField').value };

    if (type === 'map') {
      spec.latColumn = byId('cfg-latColumn').value;
      spec.lonColumn = byId('cfg-lonColumn').value;
      spec.labelColumn = byId('cfg-labelColumn').value || null;
      return spec;
    }

    spec.column = byId('cfg-column').value;
    spec.dateBin = byId('cfg-dateBin') ? byId('cfg-dateBin').value : 'month';
    spec.binWidth = byId('cfg-binWidth') ? +byId('cfg-binWidth').value : null;
    spec.cap = byId('cfg-cap') ? +byId('cfg-cap').value : null;
    if (type === 'treemap') spec.column2 = byId('cfg-column2').value || null;
    return spec;
  }

  function defaultTitle(type) {
    var kind = byId('cfg-measureKind');
    var fieldName = byId('cfg-measureField');
    var measure = !kind || kind.value === 'count' ? 'Record count'
      : (kind.value === 'sum' ? 'Sum of ' : 'Average of ') + (fieldName ? fieldName.value : '');

    if (type === 'map') return measure + ' by location';

    var columnSelect = byId('cfg-column');
    if (!columnSelect || !columnSelect.value) return measure;

    // Phrased exactly as VizCharts.subtitleFor would, so an untouched title
    // and the subtitle match and the card shows only one of them.
    var sub = byId('cfg-column2');
    if (sub && sub.value) return measure + ' by ' + columnSelect.value + ' › ' + sub.value;
    return measure + ' by ' + columnSelect.value;
  }

  function validate(spec) {
    if (spec.measure.kind !== 'count' && !spec.measure.field) {
      return 'Choose the numeric column to aggregate.';
    }
    if (spec.type === 'map') {
      if (!spec.latColumn || !spec.lonColumn) return 'A map needs both a latitude and a longitude column.';
      if (spec.latColumn === spec.lonColumn) return 'Latitude and longitude must be different columns.';
      return null;
    }
    if (!spec.column) return 'Choose a column for this chart.';
    if (spec.type === 'line' && VizData.columnType(spec.column) === 'string') {
      return 'A line chart needs a date or numeric axis.';
    }
    return null;
  }

  el.configDone.addEventListener('click', function () {
    var spec = readSpec(pendingType);
    var problem = validate(spec);
    if (problem) {
      el.configError.textContent = problem;
      el.configError.hidden = false;
      return;
    }

    try {
      addChart(spec);
      closeModal(el.configModal);
    } catch (error) {
      el.configError.textContent = error.message;
      el.configError.hidden = false;
    }
  });

  /* -------------------------------------------------------- chart cards --- */

  function addChart(spec) {
    chartSeq += 1;
    var id = 'chart-' + chartSeq;

    var card = document.createElement('div');
    card.className = 'chart-card';
    if (spec.type === 'map' || spec.type === 'treemap') card.classList.add('is-wide');

    var head = document.createElement('div');
    head.className = 'card-head';

    var titleNode = document.createElement('div');
    titleNode.className = 'card-title';
    titleNode.textContent = spec.title || VizCharts.subtitleFor(spec);
    titleNode.title = titleNode.textContent;

    var subNode = document.createElement('div');
    subNode.className = 'card-sub';
    subNode.textContent = VizCharts.subtitleFor(spec);
    // The default title is generated from the same parts as the subtitle, so
    // unless the user typed something of their own it would just repeat.
    subNode.hidden = subNode.textContent === titleNode.textContent;

    var tools = document.createElement('div');
    tools.className = 'card-tools';

    var viewToggle = null;
    if (spec.type === 'map') {
      var toggleLabel = document.createElement('label');
      toggleLabel.className = 'map-toggle';
      viewToggle = document.createElement('input');
      viewToggle.type = 'checkbox';
      toggleLabel.appendChild(viewToggle);
      toggleLabel.appendChild(document.createTextNode('Filter to map view'));
      tools.appendChild(toggleLabel);
    }

    var resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'card-reset';
    resetBtn.textContent = 'Clear filter';
    resetBtn.hidden = true;

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'card-close';
    closeBtn.innerHTML = '&times;';
    closeBtn.setAttribute('aria-label', 'Remove ' + titleNode.textContent);

    tools.appendChild(resetBtn);
    tools.appendChild(closeBtn);

    head.appendChild(titleNode);
    head.appendChild(subNode);
    head.appendChild(tools);

    var body = document.createElement('div');
    body.className = 'card-body';

    var mount = document.createElement('div');
    mount.id = id;
    body.appendChild(mount);

    var note = document.createElement('div');
    note.className = 'card-note';
    note.hidden = true;

    card.appendChild(head);
    card.appendChild(body);
    card.appendChild(note);
    el.grid.appendChild(card);

    var height = spec.type === 'map' || spec.type === 'treemap' ? TALL_HEIGHT : DEFAULT_HEIGHT;
    var handle;

    try {
      handle = VizCharts.create(spec, mount, {
        onOverflow: function (dropped, shown) {
          note.hidden = dropped === 0;
          if (dropped > 0) {
            note.textContent = 'Showing the ' + shown.toLocaleString() +
              ' largest locations; ' + dropped.toLocaleString() + ' more are filtered but not drawn.';
          }
        }
      });
    } catch (error) {
      card.remove();
      throw error;
    }

    handle.resize(Math.max(240, body.clientWidth - 24), height);
    handle.chart.render();

    var entry = {
      id: id, card: card, body: body, handle: handle,
      height: height, viewToggle: viewToggle, lastWidth: 0
    };
    charts.push(entry);

    // Keep the per-card "clear filter" affordance and the header reset in step
    // with whatever this chart's filter state has become.
    handle.chart.on('filtered.card', function () {
      resetBtn.hidden = !handle.chart.hasFilter();
      updateResetVisibility();
    });
    handle.chart.on('renderlet.card', function () {
      resetBtn.hidden = !handle.chart.hasFilter();
    });

    resetBtn.addEventListener('click', function () {
      if (viewToggle && viewToggle.checked) {
        viewToggle.checked = false;
        handle.chart.filterByView(false);
      } else {
        handle.chart.filterAll();
        dc.redrawAll();
      }
      updateResetVisibility();
    });

    if (viewToggle) {
      viewToggle.addEventListener('change', function () {
        handle.chart.filterByView(viewToggle.checked);
        updateResetVisibility();
      });
    }

    closeBtn.addEventListener('click', function () { removeChart(entry); });

    entry.observer = new ResizeObserver(debounce(function () {
      var width = Math.max(240, entry.body.clientWidth - 24);
      if (Math.abs(width - entry.lastWidth) < 8) return;
      entry.lastWidth = width;
      entry.handle.resize(width, entry.height);
      if (entry.handle.chart.rescale) entry.handle.chart.rescale();
      entry.handle.chart.redraw();
    }, 120));
    entry.lastWidth = Math.max(240, body.clientWidth - 24);
    entry.observer.observe(body);

    return entry;
  }

  /* Teardown has to be complete or a removed chart keeps filtering: its dc
     filters must be cleared, it must leave the registry so redrawAll skips it,
     and its crossfilter dimension must be disposed to free one of the 32
     slots. */
  function removeChart(entry) {
    entry.observer.disconnect();
    entry.handle.chart.filterAll();
    if (entry.handle.destroy) entry.handle.destroy();
    dc.chartRegistry.deregister(entry.handle.chart);
    VizData.releaseDimension(entry.handle.dimension);
    entry.card.remove();

    var index = charts.indexOf(entry);
    if (index !== -1) charts.splice(index, 1);

    dc.redrawAll();
    updateResetVisibility();
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      clearTimeout(timer);
      timer = setTimeout(fn, wait);
    };
  }
})();
