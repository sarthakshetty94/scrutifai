"""Drive the LibreOffice window on this desktop from a Python script, over UNO.

Every LibreOffice start listens on 127.0.0.1:2002 (the soffice and libreoffice wrappers in /usr/local/bin add
--accept), so a script run from Bash changes the open document and the user sees each change in the window.

    from desk_lo import current, save
    doc = current()                                   # the document in the front LibreOffice window
    sheet = doc.Sheets.getByIndex(0)
    sheet.getCellRangeByName("A1").String = "Month"
    sheet.getCellRangeByName("B2").Formula = "=IF(COUNT(C2:D2)=2;D2-C2;\"\")"   # English names, ; between arguments
    save(doc, "/home/agent/output/log.xlsx")          # format from the extension

Helpers for common jobs, so a script stays short. Each one is one call:

    from desk_lo import *
    doc = current()                                   # or open_doc(path), new_doc("scalc")
    s = sheet(doc, "Summary")                         # get or add a sheet (it becomes the visible one)
    write(s, "A1", [["Month", "Sales", "Cost", "Margin"],
                    ["Jan", 1200, 800, "=B2-C2"],     # a string starting with = is a formula; , or ; both work
                    ["Feb", 1350, 900, "=B3-C3"]])
    write(s, "A5", [["Total", "=SUM(B2:B3)"]])
    bold(s, "A1:D1"); fmt(s, "B2:D5", "#,##0.00"); fmt(s, "E2:E5", "0.0%"); autofit(s)
    chart(s, "A1:C3", "SalesChart", at="F2", kind="bar")   # bar, column, line, pie, scatter, area
    values(s, "A1:D5")                                # computed values back, as rows
    save(doc, "/home/agent/output/report.xlsx"); save(doc, "/home/agent/output/report.pdf")

    w = new_doc("swriter")
    heading(w, "October report", 1); para(w, "Spend rose 12% on September.")
    table(w, [["Channel", "Spend"], ["Meta", "4,210"]]); page_break(w)

    p = new_doc("simpress")
    style(p, "navy")                                  # 16:9, colours, font, accent strip: navy charcoal light sand plum
    slide(p, "October results", subtitle="Marketing review")   # a title slide
    slide(p, "Results", ["Spend £12,400", "ROAS 3.1"])    # adds a title-and-text slide
    slide(p, "Chart", image="/home/agent/output/chart.png")
"""

import os
import time

import uno
from com.sun.star.beans import PropertyValue

URL = "uno:socket,host=127.0.0.1,port=2002;urp;StarOffice.ComponentContext"

# Export filter per extension. PDF depends on the document type, so it is picked in save().
FILTERS = {
    ".xlsx": "Calc MS Excel 2007 XML",
    ".xls": "MS Excel 97",
    ".ods": "calc8",
    ".csv": "Text - txt - csv (StarCalc)",
    ".docx": "MS Word 2007 XML",
    ".doc": "MS Word 97",
    ".odt": "writer8",
    ".rtf": "Rich Text Format",
    ".txt": "Text",
    ".pptx": "Impress MS PowerPoint 2007 XML",
    ".ppt": "MS PowerPoint 97",
    ".odp": "impress8",
    ".odg": "draw8",
}
PDF = [
    ("com.sun.star.sheet.SpreadsheetDocument", "calc_pdf_Export"),
    ("com.sun.star.text.TextDocument", "writer_pdf_Export"),
    ("com.sun.star.presentation.PresentationDocument", "impress_pdf_Export"),
    ("com.sun.star.drawing.DrawingDocument", "draw_pdf_Export"),
]


def props(**values) -> tuple:
    """UNO property values, for example props(Hidden=False)."""
    return tuple(PropertyValue(Name=k, Value=v) for k, v in values.items())


def url(path: str) -> str:
    return uno.systemPathToFileUrl(os.path.abspath(path))


def desktop(timeout: float = 60):
    """LibreOffice's Desktop object. Waits up to `timeout` seconds for LibreOffice to start listening."""
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
    end = time.time() + timeout
    while True:
        try:
            ctx = resolver.resolve(URL)
            return ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
        except Exception:
            if time.time() > end:
                raise RuntimeError(
                    "LibreOffice is not running or not listening on port 2002. "
                    "Open it with the desktop_open_app tool (command `libreoffice --calc`, --writer or --impress), then run this again."
                ) from None
            time.sleep(1)


def current():
    """The document in the front LibreOffice window."""
    doc = desktop().getCurrentComponent()
    if doc is None:
        raise RuntimeError("No LibreOffice document is open. Open or create one in the window first.")
    return doc


def open_doc(path: str):
    """Open a file in a visible LibreOffice window and return the document."""
    return desktop().loadComponentFromURL(url(path), "_blank", 0, props(Hidden=False))


def new_doc(kind: str = "scalc"):
    """A new visible document: scalc, swriter, simpress or sdraw."""
    return desktop().loadComponentFromURL(f"private:factory/{kind}", "_blank", 0, props(Hidden=False))


def save(doc, path: str) -> str:
    """Save `doc` to `path` in the format its extension names. PDF and CSV are exported as copies, so the window
    keeps its document. Every other format becomes the window's file. Returns the path."""
    ext = os.path.splitext(path)[1].lower()
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    if ext == ".pdf":
        name = next((f for service, f in PDF if doc.supportsService(service)), "writer_pdf_Export")
        doc.storeToURL(url(path), props(FilterName=name))
    elif ext == ".csv":
        doc.storeToURL(url(path), props(FilterName=FILTERS[ext]))
    elif ext in FILTERS:
        doc.storeAsURL(url(path), props(FilterName=FILTERS[ext], Overwrite=True))
    else:
        raise ValueError(f"no filter for {ext}: use one of .pdf {' '.join(sorted(FILTERS))}")
    return path


# -- Calc helpers -----------------------------------------------------------------------------------------------------

def _fix_sep(formula: str) -> str:
    """UNO formulas take ; between arguments. Turn the commas of a formula written with , into ; (not in strings)."""
    if ";" in formula or "," not in formula:
        return formula
    out, quoted = [], False
    for ch in formula:
        if ch == '"':
            quoted = not quoted
        out.append(";" if ch == "," and not quoted else ch)
    return "".join(out)


def _empty(s) -> bool:
    cur = s.createCursor()
    cur.gotoEndOfUsedArea(False)
    a = cur.RangeAddress
    return a.EndRow == 0 and a.EndColumn == 0 and s.getCellByPosition(0, 0).getFormula() == ""


def sheet(doc, name: str):
    """The sheet called `name`, added at the end if missing (a new document's empty first sheet is renamed
    instead). It becomes the visible sheet."""
    sheets = doc.Sheets
    if not sheets.hasByName(name):
        first = sheets.getByIndex(0)
        if sheets.Count == 1 and _empty(first):
            first.Name = name
        else:
            sheets.insertNewByName(name, sheets.Count)
    s = sheets.getByName(name)
    _OWNER[id(s)] = (s, doc)
    try:
        doc.CurrentController.setActiveSheet(s)
    except Exception:  # noqa: BLE001  (a hidden document has no controller)
        pass
    return s


def _looks_numeric(v: str) -> bool:
    t = v.strip().replace(",", "")
    try:
        float(t)
        return True
    except ValueError:
        return "/" in t and all(p.isdigit() for p in t.split("/"))


def write(s, top_left: str, rows) -> str:
    """Write rows (lists of values) starting at `top_left`. Numbers stay numbers, strings starting with = are
    formulas (, or ; between arguments), text that looks like a number ("001") stays text, None leaves a cell
    empty. Returns the range written, e.g. 'A1:D3'."""
    rows = [list(r) for r in rows]
    if not rows:
        return top_left
    width = max(len(r) for r in rows)
    start = s.getCellRangeByName(top_left).RangeAddress
    c0, r0 = start.StartColumn, start.StartRow
    rng = s.getCellRangeByPosition(c0, r0, c0 + width - 1, r0 + len(rows) - 1)
    lines = []
    for r in rows:
        line = []
        for v in r + [None] * (width - len(r)):
            if v is None:
                line.append("")
            elif isinstance(v, bool):
                line.append("=TRUE()" if v else "=FALSE()")
            elif isinstance(v, (int, float)):
                line.append(repr(v))
            else:
                v = str(v)
                line.append(_fix_sep(v) if v.startswith("=") else ("'" + v if _looks_numeric(v) else v))
        lines.append(tuple(line))
    rng.setFormulaArray(tuple(lines))
    return rng.AbsoluteName.split(".")[-1].replace("$", "")


def values(s, ref: str):
    """The computed values of a range, as a list of rows (numbers as floats, text as str)."""
    return [list(r) for r in s.getCellRangeByName(ref).getDataArray()]


_OWNER = {}  # id(sheet object) -> (sheet, its document), filled by sheet(); the sheet is kept so ids stay unique


def _doc_of(s):
    """The document that holds sheet `s`. A sheet does not name its document over UNO, so this is the document
    sheet() got it from, or else the front document if it has a sheet of that name."""
    if id(s) in _OWNER:
        return _OWNER[id(s)][1]
    doc = desktop().getCurrentComponent()
    if doc is not None and doc.supportsService("com.sun.star.sheet.SpreadsheetDocument") and doc.Sheets.hasByName(s.Name):
        return doc
    raise RuntimeError("pass doc=... (the sheet's document): it is not the front document")


def fmt(s, ref: str, number_format: str, doc=None) -> None:
    """Apply a number format such as '#,##0.00', '0.0%', '[$£-809]#,##0.00' or 'DD/MM/YYYY' to a range."""
    from com.sun.star.lang import Locale
    formats = (doc or _doc_of(s)).NumberFormats
    key = formats.queryKey(number_format, Locale(), False)
    if key == -1:
        key = formats.addNew(number_format, Locale())
    s.getCellRangeByName(ref).NumberFormat = key


def bold(s, ref: str) -> None:
    s.getCellRangeByName(ref).CharWeight = 150.0


def fill(s, ref: str, rgb: int = 0xDDEBF7) -> None:
    """Background colour of a range, as 0xRRGGBB."""
    s.getCellRangeByName(ref).CellBackColor = rgb


def autofit(s) -> None:
    """Set every used column to its optimal width."""
    cur = s.createCursor()
    cur.gotoEndOfUsedArea(False)
    cols = s.getColumns()
    for i in range(cur.RangeAddress.EndColumn + 1):
        cols.getByIndex(i).OptimalWidth = True


CHART_TYPES = {
    "column": "com.sun.star.chart.BarDiagram", "bar": "com.sun.star.chart.BarDiagram",
    "line": "com.sun.star.chart.LineDiagram", "pie": "com.sun.star.chart.PieDiagram",
    "scatter": "com.sun.star.chart.XYDiagram", "area": "com.sun.star.chart.AreaDiagram",
}


def chart(s, ref: str, name: str, at: str = "H2", kind: str = "column", width_cm: float = 16, height_cm: float = 9,
          title: str | None = None) -> None:
    """Add (or replace) a chart of `ref`, first row and first column as labels, with its top left at cell `at`.
    kind: column (vertical bars), bar (horizontal bars), line, pie, scatter, area."""
    from com.sun.star.awt import Rectangle
    pos = s.getCellRangeByName(at).Position
    charts = s.Charts
    if charts.hasByName(name):
        charts.removeByName(name)
    charts.addNewByName(name, Rectangle(pos.X, pos.Y, int(width_cm * 1000), int(height_cm * 1000)),
                        (s.getCellRangeByName(ref).RangeAddress,), True, True)
    cdoc = charts.getByName(name).EmbeddedObject
    cdoc.Diagram = cdoc.createInstance(CHART_TYPES[kind])
    if kind == "bar":
        cdoc.Diagram.Vertical = True  # LibreOffice's "vertical" bar diagram has horizontal bars
    if title:
        cdoc.HasMainTitle = True
        cdoc.Title.String = title


def recalc(doc) -> None:
    doc.calculateAll()


# -- Writer helpers ---------------------------------------------------------------------------------------------------

def _append_cursor(doc):
    """A cursor at the end of the text, on a fresh paragraph (a new document's empty first one is reused)."""
    from com.sun.star.text.ControlCharacter import PARAGRAPH_BREAK
    t = doc.Text
    cur = t.createTextCursorByRange(t.getEnd())
    if t.getString() != "" or _has_tables(doc):
        t.insertControlCharacter(cur, PARAGRAPH_BREAK, False)
    return t, cur


def _has_tables(doc) -> bool:
    try:
        return doc.TextTables.Count > 0
    except Exception:  # noqa: BLE001
        return False


def para(doc, text: str, style: str = "Default Paragraph Style", bold_text: bool = False) -> None:
    """Append a paragraph in `style` (for example 'Text Body', 'List Bullet', 'Heading 2')."""
    t, cur = _append_cursor(doc)
    cur.ParaStyleName = style
    cur.CharWeight = 150.0 if bold_text else 100.0
    t.insertString(cur, text, False)


def heading(doc, text: str, level: int = 1) -> None:
    para(doc, text, style=f"Heading {level}")


def page_break(doc) -> None:
    """Start a new page: the next paragraph begins on it."""
    from com.sun.star.style.BreakType import PAGE_BEFORE
    t, cur = _append_cursor(doc)
    cur.BreakType = PAGE_BEFORE


def table(doc, rows, header: bool = True) -> None:
    """Append a table of rows (lists of values, shown as text). The first row is bold when header is true."""
    rows = [[("" if v is None else str(v)) for v in r] for r in rows]
    width = max(len(r) for r in rows)
    t, cur = _append_cursor(doc)
    tbl = doc.createInstance("com.sun.star.text.TextTable")
    tbl.initialize(len(rows), width)
    t.insertTextContent(cur, tbl, False)
    tbl.setDataArray(tuple(tuple(r + [""] * (width - len(r))) for r in rows))
    if header:
        tbl.getCellRangeByPosition(0, 0, width - 1, 0).CharWeight = 150.0


def _graphic(path: str):
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
    ctx = resolver.resolve(URL)
    provider = ctx.ServiceManager.createInstanceWithContext("com.sun.star.graphic.GraphicProvider", ctx)
    return provider.queryGraphic(props(URL=url(path)))


def _ratio(graphic) -> float:
    size = graphic.Size100thMM
    if size.Width <= 0:
        px = graphic.SizePixel
        return px.Height / px.Width if px.Width else 0.6
    return size.Height / size.Width


def image(doc, path: str, width_cm: float = 15) -> None:
    """Append a picture (png, jpg, svg) to a Writer document, width_cm wide."""
    from com.sun.star.awt import Size
    from com.sun.star.text.TextContentAnchorType import AS_CHARACTER
    t, cur = _append_cursor(doc)
    g = doc.createInstance("com.sun.star.text.TextGraphicObject")
    gr = _graphic(path)
    g.Graphic = gr
    g.AnchorType = AS_CHARACTER
    w = int(width_cm * 1000)
    g.Size = Size(w, int(w * _ratio(gr)))
    t.insertTextContent(cur, g, False)


# -- Impress helpers --------------------------------------------------------------------------------------------------

def _shape_empty(sh) -> bool:
    try:
        return sh.String == ""
    except Exception:  # noqa: BLE001
        return False


# Colour themes for style(): background, title text, body text, accent strip.
THEMES = {
    "navy": dict(bg=0x0F1E3D, title=0xFFFFFF, text=0xD5DEEE, accent=0x3FA9F5),
    "charcoal": dict(bg=0x1E1F24, title=0xFFFFFF, text=0xD6D7DB, accent=0xF5A524),
    "light": dict(bg=0xFFFFFF, title=0x14213D, text=0x3A4556, accent=0x2F6FEB),
    "sand": dict(bg=0xF6F1E7, title=0x1F3D2B, text=0x3B4A40, accent=0x2E8B57),
    "plum": dict(bg=0x2A1B3D, title=0xFFFFFF, text=0xE0D7EC, accent=0xE96F92),
}
_ACCENT = "desk_lo-accent"


def _master_shapes(master):
    return [master.getByIndex(i) for i in range(master.Count)]


def _styled(doc) -> bool:
    master = doc.DrawPages.getByIndex(0).MasterPage
    return any(getattr(sh, "Name", "") == _ACCENT for sh in _master_shapes(master))


def style(doc, theme: str = "navy", font: str = "Calibri", wide: bool = True) -> None:
    """Give a presentation a designed look: a `theme` from THEMES (navy, charcoal, light, sand, plum) sets the
    background, title and text colours and an accent strip on every slide, `font` the typeface, and `wide` makes
    the slides 16:9. Call it on a new presentation before adding slides. slide() calls it with the defaults when
    a new presentation has no style yet."""
    from com.sun.star.awt import Point, Size
    from com.sun.star.drawing.FillStyle import SOLID
    from com.sun.star.drawing.LineStyle import NONE
    if theme not in THEMES:
        raise ValueError(f"unknown theme {theme!r}: use one of {', '.join(THEMES)}")
    t = THEMES[theme]
    pages = doc.DrawPages
    master = pages.getByIndex(0).MasterPage
    if wide:
        for i in range(pages.Count):
            pages.getByIndex(i).Width, pages.getByIndex(i).Height = 28000, 15750
        master.Width, master.Height = 28000, 15750
    w, h = master.Width, master.Height
    mx = int(w * 0.065)
    bg = doc.createInstance("com.sun.star.drawing.Background")
    bg.FillStyle = SOLID
    bg.FillColor = t["bg"]
    master.Background = bg
    for sh in _master_shapes(master):
        kind = sh.ShapeType
        if getattr(sh, "Name", "") == _ACCENT:
            master.remove(sh)
        elif kind.endswith("TitleTextShape"):
            sh.Position, sh.Size = Point(mx, int(h * 0.06)), Size(w - 2 * mx, int(h * 0.17))
        elif kind.endswith("OutlinerShape"):
            sh.Position, sh.Size = Point(mx, int(h * 0.27)), Size(w - 2 * mx, int(h * 0.64))
    strip = doc.createInstance("com.sun.star.drawing.RectangleShape")
    master.add(strip)
    strip.Name = _ACCENT
    strip.Position, strip.Size = Point(0, 0), Size(int(w * 0.012), h)
    # A new shape's fill links to the theme's accent1 colour (FillColorTheme 4), which .pptx export writes instead of
    # FillColor. -1 unlinks it.
    strip.FillColorTheme = -1
    strip.FillStyle, strip.FillColor, strip.LineStyle = SOLID, t["accent"], NONE
    family = doc.StyleFamilies.getByName(master.Name)
    sizes = {"title": 36, "subtitle": 22, "outline1": 24, "outline2": 20, "outline3": 18}
    for name in ["title", "subtitle"] + [f"outline{i}" for i in range(1, 10)]:
        if not family.hasByName(name):
            continue
        st = family.getByName(name)
        st.CharFontName = font
        st.CharColor = t["title"] if name == "title" else t["text"]
        st.CharHeight = sizes.get(name, 16)
        if name == "title":
            st.CharWeight = 150.0  # bold
            st.ParaAdjust = 0  # left
        if name.startswith("outline"):
            st.ParaBottomMargin = 250
    for i in range(pages.Count):  # existing slides take the new master positions
        page = pages.getByIndex(i)
        page.Layout = page.Layout


def slide(doc, title: str, lines=None, image: str | None = None, subtitle: str | None = None):
    """Add a slide at the end with a title, bullet `lines` and/or an `image` file (beside the bullets, or centred
    without them). With only a `subtitle` it is a title slide (use it for the first slide). Long bullet text
    shrinks to fit. A new presentation's empty first slide is used first, and a new presentation gets the default
    style() first. Returns the slide."""
    from com.sun.star.awt import Point, Size
    from com.sun.star.drawing.TextFitToSizeType import AUTOFIT
    pages = doc.DrawPages
    first = pages.getByIndex(0)
    fresh = pages.Count == 1 and all(_shape_empty(first.getByIndex(i)) for i in range(first.Count))
    if fresh and not _styled(doc):
        style(doc)
    page = first if fresh else pages.insertNewByIndex(pages.Count - 1)
    title_only = subtitle is not None and not lines and not image
    page.Layout = 0 if title_only else 1  # title slide, or title and content
    shapes = [page.getByIndex(i) for i in range(page.Count)]
    title_shape = next((sh for sh in shapes if sh.ShapeType.endswith("TitleTextShape")), None)
    body = next((sh for sh in shapes if sh.ShapeType.endswith("OutlinerShape")), None)
    if title_shape is not None:
        title_shape.String = title
    if title_only:
        pw, ph = page.Width, page.Height
        mx = int(pw * 0.065)
        if title_shape is not None:
            title_shape.Position, title_shape.Size = Point(mx, int(ph * 0.30)), Size(pw - 2 * mx, int(ph * 0.24))
            title_shape.CharHeight = 44
        sub = next((sh for sh in shapes if sh.ShapeType.endswith("SubtitleShape")), None)
        if sub is not None:
            sub.String = subtitle
            sub.Position, sub.Size = Point(mx, int(ph * 0.56)), Size(pw - 2 * mx, int(ph * 0.14))
            sub.ParaAdjust = 0  # left, under the title
    elif body is not None:
        body.TextFitToSize = AUTOFIT
        if lines:
            body.String = "\n".join(str(x) for x in lines)
        else:
            page.remove(body)
            body = None
    if image:
        pw, ph = page.Width, page.Height
        top, margin = int(ph * 0.25), int(pw * 0.05)
        box_w = (pw // 2 - margin * 2) if body is not None else pw - margin * 2
        box_h = ph - top - margin
        g = doc.createInstance("com.sun.star.drawing.GraphicObjectShape")
        page.add(g)
        gr = _graphic(image)
        g.Graphic = gr
        ratio = _ratio(gr)
        w = min(box_w, int(box_h / ratio))
        g.Size = Size(w, int(w * ratio))
        g.Position = Point(pw - margin - w if body is not None else (pw - w) // 2, top)
        if body is not None:
            body.Size = Size(pw // 2 - margin * 2, body.Size.Height)
    try:
        doc.CurrentController.setCurrentPage(page)
    except Exception:  # noqa: BLE001
        pass
    return page


__all__ = ["props", "url", "desktop", "current", "open_doc", "new_doc", "save", "sheet", "write", "values", "fmt",
           "bold", "fill", "autofit", "chart", "recalc", "para", "heading", "page_break", "table", "image", "THEMES", "style",
           "slide"]
