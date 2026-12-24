"""Output previews: scripts the host agent copies into a run's desktop at run end (see preview.py)."""

from importlib.resources import files

SCRIPTS: dict[str, bytes] = {
    f"/tmp/preview/{name}": files(__package__).joinpath(name).read_bytes()
    for name in ("preview.py", "blender_model.py", "freecad_mesh.py", "qgis_map.py")
}
