# LibreOffice 26.8: known failures and what to do instead

- `from com.sun.star... import ...` fails with "No module named 'com'" until `uno` is loaded. Import `desk_lo` first.
- `desk_lo.current()` says no document is open: a dialog or the Start Center is in front. Close it, or use `new_doc("scalc")`.
- A cell formula set with `.Formula` shows an error when it uses `,` between arguments. Use `;`.
- `pkill -f soffice` also kills your own shell, because its command line contains the word, and it is blocked. Use the desktop_close_app tool with app `soffice`: it also removes the .~lock files.
  Better, quit with Ctrl+Q (click Don't Save if it asks about an unsaved document).
