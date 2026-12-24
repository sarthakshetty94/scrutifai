// Bash guard (opencode plugin). Blocks commands that run an app without a window, so the user watching the screen
// would see nothing, and commands that hold the Bash call open until opencode's 2-minute timeout.
const HIDDEN = [
  [/\bblender\b[^|;&]*(\s-b\b|--background)/, "Blender in background mode", "Run the script in the visible Blender window instead."],
  [/\bfreecadcmd\b/, "FreeCAD without a window", "Run the script in FreeCAD's Python console instead."],
  [/\bqgis_process\b/, "QGIS without a window", "Use the QGIS window and its Processing Toolbox instead."],
  [/\boctave-cli\b|\boctave\b[^|;&]*(--no-gui|-W\b|--eval|--no-window-system)/, "Octave without a window", "Use the Octave window instead."],
  [/\b(soffice|libreoffice)\b[^|;&]*--headless/, "LibreOffice without a window", "Drive the open LibreOffice window from a Python script with desk_lo (current, save) instead."],
  [/\bxvfb-run\b/, "an app on a hidden screen", "Run it on the desktop the user is watching instead."],
]

// The desktop apps (core/slots/app_launch/apps.py commands) plus LibreOffice's and KiCad's own programs.
const GUI_APPS = "CloudCompare|OpenStudioApp|avogadro2|blender|chromium|colmap|cura|darktable|dia|digikam|evince|" +
  "firefox|firefox-esr|fontforge|freecad|freeplane|fritzing|geany|ghb|gimp|gmsh|gnucash|gnumeric|grass|gretl|gtkwave|hugin|" +
  "inkscape|jalview|jmol|josm|jupyter|kdenlive|kicad|eeschema|pcbnew|kmymoney|krita|labplot|labplot2|librecad|libreoffice|soffice|lyx|" +
  "marble|meshlab|octave|okular|omegat|openscad|openshot-qt|paraview|pdfarranger|pencil2d|planner|prusa-slicer|psppire|" +
  "pulseview|pymol|qelectrotech|qgis|rawtherapee|saga_gui|scilab|scribus|seaview|shotcut|solvespace|spyder|sqlitebrowser|" +
  "stellarium|sweethome3d|synfigstudio|texstudio|valentina|veusz|vym|xournalpp|mousepad|ristretto|thunar"
// An app name as a program (start of a command, or after setsid/nohup/a path), then a lone `&` (not `&&`, `2>&1`
// or `&>`) before the end of that command.
const GUI_BACKGROUND = new RegExp(
  `(^|[;&|(]\\s*|\\b(setsid|nohup)\\s+(-f\\s+)?|/)(${GUI_APPS})\\b[^;|\\n]*?(?<![>&])&(?![&>\\d])`)

// [pattern, what it does, what to do instead, whether to test the command with quoted text and heredocs removed]
const STALLS = [
  [GUI_BACKGROUND, "starts a desktop app from Bash in the background",
    "Use the desktop_open_app tool: it starts the app detached and returns as soon as its window is on screen.", true],
  [/\bpkill\b[^;&|\n]*\s(-f|--full)\b|\bpgrep\b[^;&|\n]*\s-\w*f\w*\b[^\n]*\|[^\n]*\bkill\b|\$\(\s*pgrep\b[^)]*\s-\w*f\w*\b[^\n]*\bkill\b/,
    "matches processes by their whole command line, which includes this Bash call's own text, so it kills itself and the call hangs for 2 minutes",
    "Use the desktop_close_app tool (for example app 'soffice' or a window title), `pkill -x <program>`, or kill a PID.", true],
  [/\b(soffice|libreoffice)\b[^;|\n]*macro:\/\//, "runs a LibreOffice macro from the command line, which waits on the open LibreOffice and can block for minutes",
    "Drive the open window from Python instead with desk_lo: `python3 -c \"import desk_lo; help(desk_lo)\"` lists its helpers.", false],
  // `a && b &` backgrounds the whole chain in a subshell that keeps the Bash call's output open until b ends.
  // Checked on opencode 1.19.5: `cd /tmp && setsid sleep 300 >/dev/null 2>&1 & sleep 1` waits 120 s, the same
  // command without `cd /tmp &&` returns in 1 s.
  [/(&&|\|\|)(?:[^;&|\n]|>&|&>)*?(?<![>&])&(?![&>\d])/,
    "backgrounds a whole `&&` chain, whose shell keeps this Bash call open until the job ends (2-minute timeout)",
    "Run the first steps on their own and background only the job, with its output redirected: `cd dir; setsid job >/tmp/job.log 2>&1 < /dev/null &`.", true],
]

// The command without heredoc bodies and quoted text, so a `&` inside a grep pattern or a script body is not a job.
function bare(command) {
  const lines = command.split("\n"), out = []
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i])
    const tag = /<<-?\s*['"]?(\w+)['"]?/.exec(lines[i])
    if (tag) while (i + 1 < lines.length && lines[i + 1].trim() !== tag[1]) i++
  }
  return out.join("\n").replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''")
}

export const Guard = async () => ({
  "tool.execute.before": async (input, output) => {
    if (input.tool !== "bash") return
    const command = String(output.args?.command ?? "")
    for (const [pattern, what, fix] of HIDDEN) {
      if (pattern.test(command)) throw new Error(`Blocked: this runs ${what}, so the user watching the screen sees nothing. ${fix}`)
    }
    const plain = bare(command)
    for (const [pattern, what, fix, onBare] of STALLS) {
      if (pattern.test(onBare ? plain : command)) throw new Error(`Blocked: this command ${what}. ${fix}`)
    }
  },
})
