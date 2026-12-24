# LibreOffice 26.8: save and export from the open window

Save every deliverable to /home/agent/output.

From a script: `desk_lo.save(doc, "/home/agent/output/name.ext")` picks the format from the extension:
.xlsx .xls .ods .csv, .docx .doc .odt .rtf .txt, .pptx .ppt .odp, .odg and .pdf. PDF and CSV are exported as copies,
so the window keeps its document. See python-scripts-in-the-open-window.
Checked on 26.8.3: Calc wrote .xlsx and .pdf, Writer .docx, Impress .pptx.

In the window: File > Save As... and pick the type in its list, or File > Export as PDF..., and type the full path
under /home/agent/output.

To check a PDF, open it in Chromium: `chromium file:///home/agent/output/demo.pdf`.
