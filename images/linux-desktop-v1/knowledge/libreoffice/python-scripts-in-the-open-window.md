# LibreOffice 26.8: build documents with a Python script in the open window

LibreOffice listens for Python scripts whenever it runs (port 2002), so a script run from Bash changes the open
document and the user watches every change in the window. This is far faster than clicking menus or typing into cells.
Checked on 26.8.3: every snippet below ran against a visible window and saved files that openpyxl and python-docx read back.

1. Open the app with its window visible: the desktop_open_app tool with command `libreoffice --calc` (or `--writer`, `--impress`, or a file path).
   A "Welcome to LibreOffice!" dialog can appear on the first start (tick "Do not show again", close it). Scripts run even with it open.
2. Write a script under /home/agent/scripts and run it from Bash: `python3 /home/agent/scripts/step1.py`.
3. Work in steps (structure, then formulas, then formatting) so the user sees the document build up.

`import desk_lo` first: it loads `uno`, after which `from com.sun.star... import ...` works.

```python
from desk_lo import current, new_doc, open_doc, save   # current(): the document in the front window
from com.sun.star.sheet.ValidationType import LIST, DATE
from com.sun.star.sheet.ConditionOperator import GREATER_EQUAL

doc = current()                       # or new_doc("scalc"), open_doc("/home/agent/files/in.xlsx")
sheets = doc.Sheets
sheets.getByIndex(0).Name = "Log"
sheets.insertNewByName("Summary", 1)
log = sheets.getByName("Log")
log.getCellByPosition(0, 0).String = "Month"          # column 0, row 0 = A1
log.getCellRangeByName("A2:A4").setDataArray([["January"], ["February"], ["March"]])   # many cells at once
log.getCellRangeByName("B2").Value = 46027             # a date is a number of days
log.getCellRangeByName("D2").Formula = '=IF(COUNT(B2:C2)=2;C2-B2;"")'
sheets.getByName("Summary").getCellRangeByName("B1").Formula = "=SUM($Log.D2:D4)"

hdr = log.getCellRangeByName("A1:D1")
hdr.CharWeight = 150                  # bold
hdr.CellBackColor = 0xDBE5F1          # light blue
log.Columns.getByIndex(0).Width = 3000            # 1/100 mm
log.Columns.getByIndex(3).OptimalWidth = True

dates = log.getCellRangeByName("B2:C100")
fmt = doc.NumberFormats.queryKey("DD/MM/YYYY", doc.CharLocale, False)
if fmt == -1:
    fmt = doc.NumberFormats.addNew("DD/MM/YYYY", doc.CharLocale)
dates.NumberFormat = fmt

v = dates.Validation                  # read, change, write back
v.Type = DATE
v.setOperator(GREATER_EQUAL)
v.setFormula1("1")
dates.Validation = v
pick = log.getCellRangeByName("A2:A100")
v = pick.Validation
v.Type = LIST
v.setFormula1('"January";"February";"March"')     # a dropdown
pick.Validation = v

doc.CurrentController.setActiveSheet(log)
doc.CurrentController.freezeAtPosition(0, 1)      # freeze the top row
save(doc, "/home/agent/output/log.xlsx")          # format from the extension; .pdf exports a copy
```

Formula rules for `.Formula`: English function names, `;` between arguments, sheet references as `$Log.D2:D4`.
The saved .xlsx shows the usual `,` and `Log!D2:D4`.

Writer:

```python
w = new_doc("swriter")
text = w.Text
cur = text.createTextCursor()
cur.ParaStyleName = "Heading 1"
text.insertString(cur, "Report", False)
text.insertControlCharacter(cur, 0, False)        # paragraph break
cur.ParaStyleName = "Standard"          # internal name of Default Paragraph Style
text.insertString(cur, "First paragraph.", False)
table = w.createInstance("com.sun.star.text.TextTable")
table.initialize(2, 2)                            # rows, columns
text.insertTextContent(text.getEnd(), table, False)
table.getCellByName("A1").String = "Name"
save(w, "/home/agent/output/report.docx")
```

Impress: `p = new_doc("simpress")`, `pages = p.DrawPages`, `pages.insertNewByIndex(0)` adds a slide,
`pages.getByIndex(0).getByIndex(0).String = "Title"` sets the first slide's title, `save(p, ".../deck.pptx")`.

Check the saved file with openpyxl (`load_workbook(path, data_only=True)` gives the values LibreOffice calculated)
or python-docx.
