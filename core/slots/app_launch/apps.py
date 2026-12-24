"""The software the user can ask for, one entry per app on the Software page (web/src/software.ts), in its
categories. The platform opens an app that has a `command` at run start and waits for a visible window whose
title or class matches `window` (xdotool regex, case-insensitive). An app with no command is a command-line tool
or a library: nothing is opened and the agent is only told the user wants it used. Window patterns were read off
scrutifai-desktop:v1 with each app started under the run flags."""

from dataclasses import dataclass

OFFICE = "Office and documents"
CAD = "2D and 3D CAD"
THREE_D = "3D, rendering and BIM"
ELECTRONICS = "Electronics"
SIMULATION = "Simulation and 3D printing"
MATHS = "Maths, statistics and data"
SCIENCE = "Chemistry and astronomy"
BIOLOGY = "Biology"
MAPS = "Maps and GIS"
GRAPHICS = "Graphics and photo"
VIDEO = "Video and animation"
BUSINESS = "Business and planning"
WEB = "Web and code"


@dataclass(frozen=True)
class App:
    key: str
    label: str
    category: str
    command: list[str] | None = None
    window: str | None = None


_ALL = (
    # Office and documents
    App("libreoffice-writer", "LibreOffice Writer", OFFICE, ["libreoffice", "--writer"], "LibreOffice Writer"),
    App("libreoffice-calc", "LibreOffice Calc", OFFICE, ["libreoffice", "--calc"], "LibreOffice Calc"),
    App("libreoffice-impress", "LibreOffice Impress", OFFICE, ["libreoffice", "--impress"], "LibreOffice Impress"),
    App("libreoffice-draw", "LibreOffice Draw", OFFICE, ["libreoffice", "--draw"], "LibreOffice Draw"),
    App("libreoffice-base", "LibreOffice Base", OFFICE, ["libreoffice", "--base"], "Select database|LibreOffice Base"),
    App("libreoffice-math", "LibreOffice Math", OFFICE, ["libreoffice", "--math"], "LibreOffice Math"),
    App("gnumeric", "Gnumeric", OFFICE, ["gnumeric"], "Gnumeric"),
    App("texlive", "TeX Live", OFFICE),
    App("texstudio", "TeXstudio", OFFICE, ["texstudio"], "TeXstudio"),
    App("lyx", "LyX", OFFICE, ["lyx"], "LyX"),
    App("pandoc", "Pandoc", OFFICE),
    App("okular", "Okular", OFFICE, ["okular"], "Okular"),
    App("evince", "Evince", OFFICE, ["evince"], "evince|Document Viewer"),
    App("xournalpp", "Xournal++", OFFICE, ["xournalpp"], "Xournal"),
    App("pdfarranger", "PDF Arranger", OFFICE, ["pdfarranger"], "PDF Arranger|pdfarranger"),
    App("omegat", "OmegaT", OFFICE, ["omegat"], "OmegaT"),
    # 2D and 3D CAD
    App("librecad", "LibreCAD", CAD, ["librecad"], "LibreCAD|^Welcome$"),
    App("freecad", "FreeCAD", CAD, ["freecad"], "FreeCAD"),
    App("openscad", "OpenSCAD", CAD, ["openscad"], "OpenSCAD"),
    App("solvespace", "SolveSpace", CAD, ["solvespace"], "SolveSpace"),
    App("valentina", "Valentina", CAD, ["valentina"], "Valentina"),
    # 3D, rendering and BIM
    App("blender", "Blender", THREE_D, ["blender"], "Blender"),
    App("bonsai", "Bonsai (BIM in Blender)", THREE_D, ["blender"], "Blender"),
    App("sweethome3d", "Sweet Home 3D", THREE_D, ["sweethome3d"], "Sweet Home 3D"),
    # Electronics
    App("kicad", "KiCad", ELECTRONICS, ["kicad"], "KiCad"),
    App("ngspice", "ngspice", ELECTRONICS),
    App("qelectrotech", "QElectroTech", ELECTRONICS, ["qelectrotech"], "QElectroTech"),
    App("fritzing", "Fritzing", ELECTRONICS, ["fritzing"], "Fritzing"),
    App("gtkwave", "GTKWave", ELECTRONICS, ["gtkwave"], "GTKWave"),
    App("pulseview", "PulseView", ELECTRONICS, ["pulseview"], "PulseView"),
    # Simulation and 3D printing
    App("calculix", "CalculiX", SIMULATION),
    App("gmsh", "Gmsh", SIMULATION, ["gmsh"], "Gmsh"),
    App("openfoam", "OpenFOAM", SIMULATION),
    App("paraview", "ParaView", SIMULATION, ["paraview"], "ParaView"),
    App("meshlab", "MeshLab", SIMULATION, ["meshlab"], "MeshLab"),
    App("colmap", "COLMAP", SIMULATION, ["colmap", "gui"], "COLMAP"),
    App("prusa-slicer", "PrusaSlicer", SIMULATION, ["prusa-slicer"], "PrusaSlicer"),
    App("cura", "Cura", SIMULATION, ["cura"], "Cura"),
    # Maths, statistics and data
    App("octave", "Octave", MATHS, ["octave", "--gui"], "Octave"),
    App("scilab", "Scilab", MATHS, ["scilab"], "Scilab"),
    App("r", "R", MATHS),
    App("pspp", "PSPP", MATHS, ["psppire"], "PSPP|psppire"),
    App("gretl", "gretl", MATHS, ["gretl"], "gretl"),
    App("labplot", "LabPlot", MATHS, ["labplot2"], "LabPlot"),
    App("veusz", "Veusz", MATHS, ["veusz"], "Veusz"),
    App("gnuplot", "gnuplot", MATHS),
    App("python", "Python 3", MATHS),
    App("pandas", "pandas", MATHS),
    App("scipy", "SciPy", MATHS),
    App("matplotlib", "matplotlib", MATHS),
    App("spyder", "Spyder", MATHS, ["spyder"], "Spyder"),
    App("jupyter", "Jupyter Notebook", MATHS, ["jupyter", "notebook"], "Jupyter|^Home - "),
    # Chemistry and astronomy
    App("avogadro", "Avogadro", SCIENCE, ["avogadro2"], "Avogadro"),
    App("pymol", "PyMOL", SCIENCE, ["pymol"], "PyMOL"),
    App("jmol", "Jmol", SCIENCE, ["jmol"], "Jmol"),
    App("stellarium", "Stellarium", SCIENCE, ["stellarium"], "Stellarium"),
    # Maps and GIS
    App("qgis", "QGIS", MAPS, ["qgis"], "QGIS"),
    App("grass", "GRASS GIS", MAPS, ["grass", "--gui"], "GRASS"),
    App("saga", "SAGA GIS", MAPS, ["saga_gui"], "SAGA"),
    App("gdal", "GDAL", MAPS),
    App("josm", "JOSM", MAPS, ["josm"], "JOSM"),
    App("marble", "Marble", MAPS, ["marble"], "Marble"),
    # Graphics and photo
    App("gimp", "GIMP", GRAPHICS, ["gimp"], "GIMP|GNU Image"),
    App("inkscape", "Inkscape", GRAPHICS, ["inkscape"], "Inkscape"),
    App("krita", "Krita", GRAPHICS, ["krita"], "Krita"),
    App("darktable", "darktable", GRAPHICS, ["darktable"], "darktable"),
    App("rawtherapee", "RawTherapee", GRAPHICS, ["rawtherapee"], "RawTherapee"),
    App("scribus", "Scribus", GRAPHICS, ["scribus"], "Scribus"),
    App("fontforge", "FontForge", GRAPHICS, ["fontforge"], "FontForge"),
    App("hugin", "Hugin", GRAPHICS, ["hugin"], "Hugin"),
    App("digikam", "digiKam", GRAPHICS, ["digikam"], "digiKam"),
    # Video and animation
    App("kdenlive", "Kdenlive", VIDEO, ["kdenlive"], "Kdenlive"),
    App("shotcut", "Shotcut", VIDEO, ["shotcut"], "Shotcut"),
    App("openshot", "OpenShot", VIDEO, ["openshot-qt"], "OpenShot"),
    App("handbrake", "HandBrake", VIDEO, ["ghb"], "HandBrake|ghb"),
    App("ffmpeg", "FFmpeg", VIDEO),
    App("synfig", "Synfig Studio", VIDEO, ["synfigstudio"], "Synfig"),
    App("pencil2d", "Pencil2D", VIDEO, ["pencil2d"], "Pencil2D"),
    # Business and planning
    App("gnucash", "GnuCash", BUSINESS, ["gnucash"], "GnuCash"),
    App("kmymoney", "KMyMoney", BUSINESS, ["kmymoney"], "KMyMoney"),
    App("planner", "Planner", BUSINESS, ["planner"], "Planner"),
    App("freeplane", "Freeplane", BUSINESS, ["freeplane"], "Freeplane"),
    App("vym", "VYM", BUSINESS, ["vym"], "VYM"),
    App("dia", "Dia", BUSINESS, ["dia"], "Dia"),
    App("graphviz", "Graphviz", BUSINESS),
    App("plantuml", "PlantUML", BUSINESS),
    # Web and code
    App("chromium", "Chromium", WEB, ["chromium"], "Chromium"),
    App("firefox", "Firefox", WEB, ["firefox-esr"], "Firefox"),
    App("geany", "Geany", WEB, ["geany"], "Geany"),
    App("sqlitebrowser", "DB Browser for SQLite", WEB, ["sqlitebrowser"], "DB Browser for SQLite|sqlitebrowser"),
    # Apps for architects (2026-11-16), here at the end so every earlier app keeps its medallion art.
    # OpenStudio's window title is the model name ("Untitled*"), so it matches on its class, OpenStudioApp.
    App("libredwg", "LibreDWG", CAD),
    App("cloudcompare", "CloudCompare", SIMULATION, ["CloudCompare"], "CloudCompare"),
    App("openstudio", "OpenStudio", SIMULATION, ["OpenStudioApp"], "OpenStudio"),
    # Molecular biology apps (2026-11-22): sequence alignment and evolutionary trees. At the end for the same reason.
    App("mafft", "MAFFT", BIOLOGY),
    App("muscle", "MUSCLE", BIOLOGY),
    App("clustalo", "Clustal Omega", BIOLOGY),
    App("iqtree", "IQ-TREE", BIOLOGY),
    App("fasttree", "FastTree", BIOLOGY),
    App("seaview", "SeaView", BIOLOGY, ["seaview"], "seaview"),
    App("jalview", "Jalview", BIOLOGY, ["jalview"], "Jalview"),
    App("biopython", "Biopython", BIOLOGY),
    App("ape", "ape", BIOLOGY),
)

APPS: dict[str, App] = {a.key: a for a in _ALL}
assert len(APPS) == len(_ALL), "duplicate app key"
assert all((a.command is None) == (a.window is None) for a in _ALL), "a command needs a window pattern"
