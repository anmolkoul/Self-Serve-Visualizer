"""Self-serve visualization tool.

Flask serves a single page; the browser does all the aggregation via
crossfilter/dc.js. This backend is deliberately stateless: an upload is parsed
in memory, returned as JSON, and forgotten. Nothing touches disk.
"""

import io
import json
import re

import pandas as pd
from flask import Flask, Response, jsonify, render_template, request

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 100 * 1024 * 1024  # 100 MB

CSV_EXTENSIONS = {".csv", ".tsv", ".txt"}
EXCEL_EXTENSIONS = {".xlsx", ".xlsm", ".xls"}

# Rows scanned when guessing whether an object column holds dates.
TYPE_SAMPLE_SIZE = 200

# A date-ish string needs a separator somewhere. Without this guard a column of
# bare years ("2019", "2020") parses cleanly as timestamps and gets mistyped.
DATE_HINT = re.compile(r"\d[-/:\s]\d")


def _extension(filename):
    name = (filename or "").lower()
    dot = name.rfind(".")
    return name[dot:] if dot != -1 else ""


def _read_csv(stream):
    """Read a delimited file, falling back through encodings and separators.

    The fast C parser is tried first on commas. Only if that lands everything
    in a single column -- the signature of a tab or semicolon file -- does it
    fall back to the python engine's delimiter sniffing, which is far slower.
    """
    raw = stream.read()
    last_error = None

    for encoding in ("utf-8", "utf-8-sig", "latin-1"):
        try:
            df = pd.read_csv(io.BytesIO(raw), encoding=encoding)
        except UnicodeDecodeError as exc:
            last_error = exc
            continue
        except Exception as exc:  # noqa: BLE001 - retried by the sniffer below
            last_error = exc
            df = None

        if df is not None and len(df.columns) > 1:
            return df

        try:
            return pd.read_csv(
                io.BytesIO(raw), encoding=encoding, sep=None, engine="python"
            )
        except UnicodeDecodeError as exc:
            last_error = exc
        except Exception as exc:  # noqa: BLE001 - reported to the client
            last_error = exc
            if df is not None:
                return df  # single-column file really is single-column

    raise ValueError(f"Could not parse this file as delimited text ({last_error}).")


def _read_excel(stream, sheet):
    raw = io.BytesIO(stream.read())
    book = pd.ExcelFile(raw)
    sheets = list(book.sheet_names)
    if not sheets:
        raise ValueError("This workbook has no sheets.")
    active = sheet if sheet in sheets else sheets[0]
    return book.parse(active), sheets, active


def _looks_like_dates(series):
    """True when an object column is confidently a date column."""
    sample = series.dropna().head(TYPE_SAMPLE_SIZE)
    if sample.empty:
        return False
    text = sample.astype(str)
    if text.str.contains(DATE_HINT).mean() < 0.8:
        return False
    parsed = pd.to_datetime(text, errors="coerce", format="mixed")
    return parsed.notna().mean() >= 0.8


def _infer_types(df):
    """Classify every column as number, date or string.

    Date-like object columns are converted in place so they serialize as ISO
    strings and the client can hand them straight to d3 time scales.
    """
    columns = []
    for name in df.columns:
        series = df[name]
        if pd.api.types.is_bool_dtype(series):
            # Booleans are far more useful as two categories than as 0/1.
            df[name] = series.astype(str)
            kind = "string"
        elif pd.api.types.is_numeric_dtype(series):
            kind = "number"
        elif pd.api.types.is_datetime64_any_dtype(series):
            kind = "date"
        elif _looks_like_dates(series):
            df[name] = pd.to_datetime(series, errors="coerce", format="mixed")
            kind = "date"
        else:
            kind = "string"
        columns.append({"name": str(name), "type": kind})
    return columns


def _clean_headers(df):
    """Give every column a unique, non-empty string name."""
    seen = {}
    names = []
    for index, raw in enumerate(df.columns):
        name = str(raw).strip() or f"Column {index + 1}"
        if name in seen:
            seen[name] += 1
            name = f"{name} ({seen[name]})"
        else:
            seen[name] = 0
        names.append(name)
    df.columns = names
    return df


@app.route("/")
def index():
    return render_template("index.html")


@app.post("/api/upload")
def upload():
    upload_file = request.files.get("file")
    if upload_file is None or not upload_file.filename:
        return jsonify({"error": "No file was included in the upload."}), 400

    extension = _extension(upload_file.filename)
    if extension not in CSV_EXTENSIONS | EXCEL_EXTENSIONS:
        allowed = ", ".join(sorted(CSV_EXTENSIONS | EXCEL_EXTENSIONS))
        return (
            jsonify({"error": f"Unsupported file type '{extension}'. Allowed: {allowed}"}),
            400,
        )

    try:
        if extension in EXCEL_EXTENSIONS:
            df, sheets, active_sheet = _read_excel(
                upload_file.stream, request.form.get("sheet")
            )
        else:
            df = _read_csv(upload_file.stream)
            sheets, active_sheet = [], None
    except ImportError as exc:
        # Most likely a missing engine for legacy .xls files.
        return jsonify({"error": f"Missing reader for this file type: {exc}"}), 400
    except Exception as exc:  # noqa: BLE001 - surfaced to the user verbatim
        return jsonify({"error": f"Could not read the file: {exc}"}), 400

    if df.empty or not len(df.columns):
        return jsonify({"error": "That file has no data rows."}), 400

    df = _clean_headers(df)
    columns = _infer_types(df)

    meta = {
        "columns": columns,
        "row_count": int(len(df)),
        "sheets": sheets,
        "active_sheet": active_sheet,
        "filename": upload_file.filename,
    }

    # to_json handles NaN -> null, numpy scalars and ISO dates in one pass;
    # splicing it into the metadata avoids re-parsing the whole table in python.
    rows_json = df.to_json(orient="records", date_format="iso")
    body = f"{json.dumps(meta)[:-1]},\"rows\":{rows_json}}}"
    return Response(body, mimetype="application/json")


@app.errorhandler(413)
def too_large(_error):
    limit_mb = app.config["MAX_CONTENT_LENGTH"] // (1024 * 1024)
    return jsonify({"error": f"That file is larger than the {limit_mb} MB limit."}), 413


if __name__ == "__main__":
    app.run(debug=True, port=5000)
