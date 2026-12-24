"""Rule B1: nothing outside hosted/ may import hosted."""

import ast
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKIP = {".git", "node_modules", ".venv", "dist", "data", "hosted"}
WEB_SUFFIXES = {".ts", ".tsx", ".mjs", ".json"}
WEB_PATTERN = re.compile(r"""["'`][^"'`]*\bhosted/""")


def _walk(base: Path, root: Path, suffixes: set[str]):
    for path in sorted(base.rglob("*")):
        if not path.is_file() or path.suffix not in suffixes:
            continue
        if SKIP & set(path.relative_to(root).parts):
            continue
        yield path


def _call_name(func: ast.expr) -> str:
    if isinstance(func, ast.Name):
        return func.id
    if isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name):
        return f"{func.value.id}.{func.attr}"
    return ""


def python_offenders(root: Path) -> list[str]:
    found: list[str] = []
    for path in _walk(root, root, {".py"}):
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"))
        except (SyntaxError, UnicodeDecodeError):
            continue
        rel = path.relative_to(root).as_posix()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                if any(a.name.split(".")[0] == "hosted" for a in node.names):
                    found.append(f"{rel}:{node.lineno}")
            elif isinstance(node, ast.ImportFrom):
                if node.level == 0 and (node.module or "").split(".")[0] == "hosted":
                    found.append(f"{rel}:{node.lineno}")
            elif isinstance(node, ast.Call):
                if _call_name(node.func) in {"importlib.import_module", "__import__"} and node.args:
                    arg = node.args[0]
                    if (
                        isinstance(arg, ast.Constant)
                        and isinstance(arg.value, str)
                        and arg.value.startswith("hosted")
                    ):
                        found.append(f"{rel}:{node.lineno}")
    return sorted(found)


def web_offenders(root: Path) -> list[str]:
    web = root / "web"
    if not web.is_dir():
        return []
    found: list[str] = []
    for path in _walk(web, root, WEB_SUFFIXES):
        rel = path.relative_to(root).as_posix()
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except UnicodeDecodeError:
            continue
        for number, line in enumerate(lines, 1):
            if WEB_PATTERN.search(line):
                found.append(f"{rel}:{number}")
    return sorted(found)


def test_nothing_outside_hosted_imports_hosted():
    assert python_offenders(ROOT) == []


def test_web_core_never_names_the_addon_folder():
    assert web_offenders(ROOT) == []


def test_the_check_sees_an_import(tmp_path):
    (tmp_path / "core").mkdir()
    (tmp_path / "core" / "x.py").write_text("from hosted.billing import plans\n")
    (tmp_path / "core" / "y.py").write_text("import importlib\nimportlib.import_module('hosted.limits')\n")
    assert sorted(python_offenders(tmp_path)) == ["core/x.py:1", "core/y.py:2"]


def test_the_web_check_sees_a_path(tmp_path):
    (tmp_path / "web" / "src").mkdir(parents=True)
    (tmp_path / "web" / "src" / "a.tsx").write_text("import { X } from '../../hosted/web/pages/X'\n")
    assert web_offenders(tmp_path) == ["web/src/a.tsx:1"]
