#!/usr/bin/env python3
"""Print what a file holds, for the desktop `check_file` tool: the agent checks its own output in one call.

    checkfile.py <path> [--sheet NAME] [--rows N]

Spreadsheets show each sheet's used cells with computed values and formulas. When LibreOffice is running, the
file is loaded hidden through it (desk_lo), so formulas are calculated even in a file no program has calculated.
Otherwise .xlsx shows the values last saved in it (openpyxl) and .ods the saved office:value attributes.
Text documents and slides show their text, PDFs their page count and text, DXF drawings their layers, entities
and texts. Output is capped at MAX_CHARS.
"""
import argparse
import csv
import os
import re
import subprocess
import sys
import zipfile

MAX_CHARS = 12000
SHEETS = {".xlsx", ".xlsm", ".xls", ".ods", ".fods"}
TEXT_DOCS = {".docx", ".odt", ".doc", ".rtf"}
SLIDES = {".pptx", ".odp", ".ppt"}
# LibreOffice error codes as Calc shows them (help: "Error codes in LibreOffice Calc").
ERRORS = {501: "Err:501 invalid character", 502: "Err:502 invalid argument", 503: "#NUM!", 504: "Err:504 parameter list",
          507: "Err:507 missing pair", 508: "Err:508 missing bracket", 509: "Err:509 missing operator",
          510: "Err:510 missing variable", 511: "Err:511 missing variable", 519: "#VALUE!", 520: "Err:520",
          522: "Err:522 circular reference", 523: "Err:523 no convergence", 524: "#REF!", 525: "#NAME?",
          532: "#DIV/0!", 533: "Err:533 nested arrays", 540: "Err:540", 32767: "#NULL!"}


def col_name(i: int) -> str:
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def fmt_value(v) -> str:
    if isinstance(v, float):
        return repr(int(v)) if v.is_integer() and abs(v) < 1e15 else f"{v:.10g}"
    return repr(v) if isinstance(v, str) else str(v)


def sheet_lines(name, cells, max_rows, total_rows, total_cols, errors):
    """cells: {(row, col): (value, formula or None)}, 0-based."""
    out = [f"Sheet \"{name}\": used area A1:{col_name(max(total_cols - 1, 0))}{max(total_rows, 1)}"
           f" ({total_rows} rows x {total_cols} columns)"]
    rows = sorted({r for r, _ in cells})
    for r in rows[:max_rows]:
        parts = []
        for (rr, c) in sorted(k for k in cells if k[0] == r):
            v, f = cells[(rr, c)]
            parts.append(f"{col_name(c)}{r + 1}={fmt_value(v)}" + (f" ({f})" if f else ""))
        out.append("  " + " | ".join(parts))
    if len(rows) > max_rows:
        out.append(f"  ... {len(rows) - max_rows} more rows. Use rows=N to see more, or read the cells you need.")
    if errors:
        out.append(f"  ERRORS in {len(errors)} cells: " + ", ".join(errors[:20]))
    return out


def lo_running() -> bool:
    import socket
    try:
        with socket.create_connection(("127.0.0.1", 2002), timeout=0.5):
            return True
    except OSError:
        return False


def sheets_via_lo(path, only, max_rows):
    import desk_lo
    desk = desk_lo.desktop(timeout=5)
    target = desk_lo.url(path)
    doc, opened_here = None, False
    comps = desk.getComponents().createEnumeration()
    while comps.hasMoreElements():
        c = comps.nextElement()
        if getattr(c, "URL", None) == target:
            doc = c
    note = "read from the open LibreOffice window (includes unsaved changes)"
    if doc is None:
        doc = desk.loadComponentFromURL(target, "_blank", 0, desk_lo.props(Hidden=True, ReadOnly=True))
        opened_here, note = True, "loaded hidden in LibreOffice and recalculated"
    try:
        if opened_here:
            doc.calculateAll()
        lines = [f"{path}: {note}"]
        for i in range(doc.Sheets.Count):
            sh = doc.Sheets.getByIndex(i)
            if only and sh.Name != only:
                continue
            cur = sh.createCursor()
            cur.gotoEndOfUsedArea(False)
            nrows, ncols = cur.RangeAddress.EndRow + 1, cur.RangeAddress.EndColumn + 1
            rng = sh.getCellRangeByPosition(0, 0, ncols - 1, min(nrows, 5000) - 1)
            data, forms = rng.getDataArray(), rng.getFormulaArray()
            cells, errors = {}, []
            for r, (drow, frow) in enumerate(zip(data, forms)):
                for c, (v, f) in enumerate(zip(drow, frow)):
                    if v == "" and f == "":
                        continue
                    formula = f if isinstance(f, str) and f.startswith("=") else None
                    if formula and v in ("", None):
                        cell = sh.getCellByPosition(c, r)
                        if cell.getError():
                            v = ERRORS.get(cell.getError(), f"Err:{cell.getError()}")
                            errors.append(f"{col_name(c)}{r + 1} {v}")
                    elif isinstance(v, str) and (v.startswith("#") and v.endswith(("!", "?", "A")) or v.startswith("Err:")):
                        errors.append(f"{col_name(c)}{r + 1} {v}")
                    cells[(r, c)] = (v, formula)
            lines += sheet_lines(sh.Name, cells, max_rows, nrows if cells else 0, ncols if cells else 0, errors)
        return lines
    finally:
        if opened_here:
            doc.close(True)


def sheets_via_files(path, only, max_rows):
    ext = os.path.splitext(path)[1].lower()
    lines = [f"{path}: LibreOffice is not running, so these are the values last saved in the file "
             "(a formula never calculated shows None). Open LibreOffice for recalculated values."]
    if ext in (".xlsx", ".xlsm"):
        import openpyxl
        wf = openpyxl.load_workbook(path, data_only=False, read_only=True)
        wv = openpyxl.load_workbook(path, data_only=True, read_only=True)
        for name in wf.sheetnames:
            if only and name != only:
                continue
            cells, errors, nrows, ncols = {}, [], 0, 0
            for r, (rf, rv) in enumerate(zip(wf[name].iter_rows(values_only=True), wv[name].iter_rows(values_only=True))):
                for c, (f, v) in enumerate(zip(rf, rv)):
                    if f is None and v is None:
                        continue
                    formula = f if isinstance(f, str) and f.startswith("=") else None
                    if isinstance(v, str) and v.startswith("#"):
                        errors.append(f"{col_name(c)}{r + 1}")
                    cells[(r, c)] = (v, formula)
                    nrows, ncols = max(nrows, r + 1), max(ncols, c + 1)
            lines += sheet_lines(name, cells, max_rows, nrows, ncols, errors)
        return lines
    if ext == ".ods":
        from odf.opendocument import load
        from odf.table import Table, TableRow, TableCell
        from odf import teletype
        doc = load(path)
        for t in doc.spreadsheet.getElementsByType(Table):
            name = t.getAttribute("name")
            if only and name != only:
                continue
            cells, errors, r = {}, [], 0
            nrows = ncols = 0
            for row in t.getElementsByType(TableRow):
                rrep = int(row.getAttribute("numberrowsrepeated") or 1)
                c = 0
                for cell in row.getElementsByType(TableCell):
                    crep = int(cell.getAttribute("numbercolumnsrepeated") or 1)
                    f = cell.getAttribute("formula")
                    vt = cell.getAttribute("valuetype")
                    v = cell.getAttribute("value") if vt in ("float", "percentage", "currency") else teletype.extractText(cell)
                    if vt in ("float", "percentage", "currency") and v is not None:
                        v = float(v)
                    if v not in (None, "") or f:
                        for k in range(min(crep, 50)):
                            cells[(r, c + k)] = (v, f.replace("of:", "") if f else None)
                        nrows, ncols = max(nrows, r + 1), max(ncols, c + min(crep, 50))
                    c += crep
                r += rrep if rrep < 1000 else 1
            lines += sheet_lines(name, cells, max_rows, nrows, ncols, errors)
        return lines
    return lines + ["(this format needs LibreOffice running)"]


def csv_lines(path, max_rows):
    with open(path, newline="", encoding="utf-8", errors="replace") as f:
        rows = list(csv.reader(f))
    out = [f"{path}: CSV, {len(rows)} rows, {max((len(r) for r in rows), default=0)} columns"]
    out += ["  " + " | ".join(r) for r in rows[:max_rows]]
    if len(rows) > max_rows:
        out.append(f"  ... {len(rows) - max_rows} more rows")
    return out


def xml_text(data: bytes, tag: str) -> list[str]:
    return [t for t in re.findall(rf"<{tag}[^>]*>([^<]*)</{tag}>", data.decode("utf-8", "replace")) if t.strip()]


def doc_lines(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".docx":
        import docx
        d = docx.Document(path)
        out = [f"{path}: Word document, {len(d.paragraphs)} paragraphs, {len(d.tables)} tables, "
               f"{len(d.inline_shapes)} inline images, {len(d.sections)} sections"]
        for p in d.paragraphs:
            if p.text.strip():
                style = p.style.name if p.style is not None else ""
                out.append(f"  [{style}] {p.text}" if style and style != "Normal" else f"  {p.text}")
        for i, t in enumerate(d.tables, 1):
            out.append(f"  Table {i}: {len(t.rows)} rows x {len(t.columns)} columns")
            for row in t.rows[:15]:
                out.append("    " + " | ".join(c.text.strip() for c in row.cells))
        return out
    if ext == ".odt":
        from odf.opendocument import load
        from odf import text as otext, teletype
        from odf.table import Table
        d = load(path)
        heads = d.getElementsByType(otext.H)
        paras = d.getElementsByType(otext.P)
        out = [f"{path}: OpenDocument text, {len(heads)} headings, {len(paras)} paragraphs, "
               f"{len(d.getElementsByType(Table))} tables"]
        from odf.table import TableRow, TableCell
        for el in d.text.childNodes:
            if el.qname[1] == "table":
                rows = el.getElementsByType(TableRow)
                out.append(f"  Table: {len(rows)} rows")
                for row in rows[:15]:
                    out.append("    " + " | ".join(teletype.extractText(c).strip() for c in row.getElementsByType(TableCell)))
                continue
            s = teletype.extractText(el).strip()
            if s:
                out.append(("  # " if el.qname[1] == "h" else "  ") + s)
        return out
    return pdf_or_convert(path)


def slide_lines(path):
    ext = os.path.splitext(path)[1].lower()
    out = []
    if ext == ".pptx":
        with zipfile.ZipFile(path) as z:
            names = sorted((n for n in z.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n)),
                           key=lambda n: int(re.findall(r"\d+", n)[-1]))
            out.append(f"{path}: PowerPoint, {len(names)} slides")
            for i, n in enumerate(names, 1):
                data = z.read(n)
                pics = data.count(b"<p:pic>") + data.count(b"<p:pic ")
                charts = data.count(b"/chart")
                out.append(f"  Slide {i}: " + " / ".join(xml_text(data, "a:t"))
                           + (f"  [{pics} pictures]" if pics else "") + (f"  [{charts} charts]" if charts else ""))
        return out
    if ext == ".odp":
        with zipfile.ZipFile(path) as z:
            data = z.read("content.xml").decode("utf-8", "replace")
        pages = re.findall(r"<draw:page\b.*?</draw:page>", data, re.S)
        out.append(f"{path}: OpenDocument presentation, {len(pages)} slides")
        for i, p in enumerate(pages, 1):
            texts = [t for t in re.findall(r">([^<>]+)<", p) if t.strip()]
            out.append(f"  Slide {i}: " + " / ".join(texts)
                       + (f"  [{p.count('<draw:image')} images]" if "<draw:image" in p else "")
                       + ("  [chart]" if "<draw:object" in p else ""))
        return out
    return pdf_or_convert(path)


def pdf_lines(path):
    info = subprocess.run(["pdfinfo", path], capture_output=True, text=True, timeout=20).stdout
    pages = re.search(r"Pages:\s+(\d+)", info)
    size = re.search(r"Page size:\s+(.+)", info)
    text = subprocess.run(["pdftotext", "-layout", "-l", "10", path, "-"], capture_output=True, text=True, timeout=30).stdout
    out = [f"{path}: PDF, {pages.group(1) if pages else '?'} pages" + (f", page size {size.group(1).strip()}" if size else "")
           + ". Use page=N to see a page as an image."]
    for i, page in enumerate(text.split("\f")[:10], 1):
        if page.strip():
            out.append(f"--- page {i} ---")
            out += [ln.rstrip() for ln in page.splitlines() if ln.strip()]
    return out


def pdf_or_convert(path):
    return [f"{path}: {os.path.getsize(path)} bytes. This format is not read here: save it as .docx/.odt/.pptx/.pdf to check it."]


def dxf_lines(path):
    import ezdxf
    from collections import Counter
    doc = ezdxf.readfile(path)
    msp = doc.modelspace()
    ents = list(msp)
    out = [f"{path}: DXF {doc.dxfversion}, units {doc.units}, {len(ents)} entities in model space"]
    try:
        from ezdxf import bbox
        ext = bbox.extents(msp)
        if ext.has_data:
            out.append(f"  extents ({ext.extmin.x:.2f}, {ext.extmin.y:.2f}) to ({ext.extmax.x:.2f}, {ext.extmax.y:.2f})")
    except Exception:  # noqa: BLE001
        pass
    out.append("  entities: " + ", ".join(f"{k} {v}" for k, v in Counter(e.dxftype() for e in ents).most_common()))
    per_layer = Counter(e.dxf.layer for e in ents)
    out.append("  layers: " + ", ".join(f"{l.dxf.name} ({per_layer.get(l.dxf.name, 0)})" for l in doc.layers))
    texts = [e for e in ents if e.dxftype() in ("TEXT", "MTEXT")]
    for e in texts[:60]:
        s = e.plain_text() if e.dxftype() == "MTEXT" else e.dxf.text
        p = e.dxf.insert
        out.append(f"  text [{e.dxf.layer}] at ({p.x:.1f}, {p.y:.1f}): {s}")
    if len(texts) > 60:
        out.append(f"  ... {len(texts) - 60} more texts")
    dims = [e for e in ents if e.dxftype() == "DIMENSION"]
    for e in dims[:30]:
        try:
            out.append(f"  dimension [{e.dxf.layer}] = {e.get_measurement():.3f}" + (f" text '{e.dxf.text}'" if e.dxf.text else ""))
        except Exception:  # noqa: BLE001
            pass
    return out


def plain_lines(path, max_rows):
    with open(path, "rb") as f:
        head = f.read(MAX_CHARS)
    if b"\0" in head:
        r = subprocess.run(["file", "-b", path], capture_output=True, text=True, timeout=10)
        return [f"{path}: {os.path.getsize(path)} bytes, {r.stdout.strip()}"]
    lines = head.decode("utf-8", "replace").splitlines()
    return [f"{path}: text, {os.path.getsize(path)} bytes"] + lines[: max_rows * 3]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path")
    ap.add_argument("--sheet")
    ap.add_argument("--rows", type=int, default=40)
    a = ap.parse_args()
    path = os.path.abspath(a.path)
    if not os.path.exists(path):
        print(f"{path} does not exist.")
        return
    if os.path.isdir(path):
        entries = sorted(os.listdir(path))
        print(f"{path}: folder with {len(entries)} entries")
        for e in entries[:200]:
            p = os.path.join(path, e)
            print(f"  {e}/" if os.path.isdir(p) else f"  {e}  {os.path.getsize(p)} bytes")
        return
    ext = os.path.splitext(path)[1].lower()
    if ext in SHEETS:
        try:
            lines = sheets_via_lo(path, a.sheet, a.rows) if lo_running() else sheets_via_files(path, a.sheet, a.rows)
        except Exception as e:  # noqa: BLE001  (UNO raises its own types)
            lines = [f"(LibreOffice could not read it: {e}; showing saved values)"] + sheets_via_files(path, a.sheet, a.rows)
    elif ext == ".csv":
        lines = csv_lines(path, a.rows)
    elif ext in TEXT_DOCS:
        lines = doc_lines(path)
    elif ext in SLIDES:
        lines = slide_lines(path)
    elif ext == ".pdf":
        lines = pdf_lines(path)
    elif ext == ".dxf":
        lines = dxf_lines(path)
    else:
        lines = plain_lines(path, a.rows)
    text = "\n".join(lines)
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS] + f"\n... cut at {MAX_CHARS} characters."
    print(text)


if __name__ == "__main__":
    sys.exit(main())
