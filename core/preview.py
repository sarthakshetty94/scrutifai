"""Output previews: the files host_agent/preview makes for an output, stored as run files of kind "preview" at
"<output path>/<name>". Only the names below are ever served, each as a fixed type, so a preview can never run
script on the site."""

PREVIEW_TYPES = {
    "thumb.png": "image/png",
    "preview.pdf": "application/pdf",
    "preview.mp4": "video/mp4",
    "model.glb": "model/gltf-binary",
}
SHEET_TYPE = "text/plain; charset=utf-8"  # sheets/NN <sheet name>.csv, read by the page's grid


def preview_media_type(name: str) -> str | None:
    """The type a preview file is served as, or None if `name` is not a preview name."""
    if name in PREVIEW_TYPES:
        return PREVIEW_TYPES[name]
    rest = name.removeprefix("sheets/")
    if rest != name and rest.endswith(".csv") and "/" not in rest:
        return SHEET_TYPE
    return None


def preview_owner(path: str) -> str | None:
    """The output a preview file belongs to: "<output>/<name>", or "<output>/sheets/<name>" for a sheet."""
    parts = path.split("/")
    if len(parts) >= 3 and parts[-2] == "sheets":
        return "/".join(parts[:-2])
    return "/".join(parts[:-1]) if len(parts) >= 2 else None


def split_preview(path: str) -> tuple[str, str] | None:
    """(output path, preview name) for a preview file's path, or None if its name is not a preview name."""
    owner = preview_owner(path)
    if not owner:
        return None
    name = path[len(owner) + 1 :]
    return (owner, name) if preview_media_type(name) else None


def _type(names: list[str]) -> str:
    if "model.glb" in names:
        return "model"
    if any(n.startswith("sheets/") for n in names):
        return "sheets"
    if "preview.pdf" in names:
        return "pdf"
    if "preview.mp4" in names:
        return "video"
    return "image"


def attach(outputs: list[dict], preview_paths: list[str]) -> None:
    """Set each output dict's "preview" to {"type", "files"} from the preview paths that belong to it, or None."""
    by_owner: dict[str, list[str]] = {}
    for path in preview_paths:
        if (split := split_preview(path)) is not None:
            by_owner.setdefault(split[0], []).append(split[1])
    for out in outputs:
        names = sorted(by_owner.get(out["path"], []))
        out["preview"] = {"type": _type(names), "files": names} if names else None
