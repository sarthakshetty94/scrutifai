"""Which preview files belong to which output, and the type each is served as."""

from core.preview import attach, preview_media_type, preview_owner, split_preview


def _out(path):
    return {"path": path, "size_bytes": 1}


def test_media_types():
    assert preview_media_type("thumb.png") == "image/png"
    assert preview_media_type("preview.pdf") == "application/pdf"
    assert preview_media_type("preview.mp4") == "video/mp4"
    assert preview_media_type("model.glb") == "model/gltf-binary"
    assert preview_media_type("sheets/01 Data.csv").startswith("text/plain")
    for bad in ("x.html", "thumb.svg", "sheets/a/b.csv", "sheets/x.html", "other.png", ""):
        assert preview_media_type(bad) is None, bad


def test_owner_and_split():
    assert preview_owner("a.odt/thumb.png") == "a.odt"
    assert preview_owner("plans/x.ods/sheets/01 A.csv") == "plans/x.ods"
    assert preview_owner("thumb.png") is None
    assert split_preview("plans/x.ods/sheets/01 A.csv") == ("plans/x.ods", "sheets/01 A.csv")
    assert split_preview("a.odt/thumb.png") == ("a.odt", "thumb.png")
    assert split_preview("a.odt/evil.html") is None
    assert split_preview("thumb.png") is None


def test_attach_types():
    outs = [_out(p) for p in ("m.step", "b.ods", "r.odt", "c.webm", "l.svg", "n.txt", "a.odt.bak")]
    attach(
        outs,
        [
            "m.step/thumb.png",
            "m.step/model.glb",
            "b.ods/thumb.png",
            "b.ods/sheets/02 Pivot.csv",
            "b.ods/sheets/01 Data.csv",
            "r.odt/preview.pdf",
            "r.odt/thumb.png",
            "c.webm/preview.mp4",
            "l.svg/thumb.png",
            "a.odt/thumb.png",  # no output a.odt: not attached to a.odt.bak
            "r.odt/evil.html",  # not a preview name
        ],
    )
    by = {o["path"]: o["preview"] for o in outs}
    assert by["m.step"] == {"type": "model", "files": ["model.glb", "thumb.png"]}
    assert by["b.ods"] == {"type": "sheets", "files": ["sheets/01 Data.csv", "sheets/02 Pivot.csv", "thumb.png"]}
    assert by["r.odt"] == {"type": "pdf", "files": ["preview.pdf", "thumb.png"]}
    assert by["c.webm"] == {"type": "video", "files": ["preview.mp4"]}
    assert by["l.svg"] == {"type": "image", "files": ["thumb.png"]}
    assert by["n.txt"] is None
    assert by["a.odt.bak"] is None
