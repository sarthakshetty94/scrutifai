import pytest

from core.settings import settings
from core.storage import get_storage, output_key, video_key


@pytest.fixture
def storage(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path / "store"))
    monkeypatch.setattr(settings, "storage_backend", "local")
    return get_storage()


async def _chunks(*parts):
    for p in parts:
        yield p


async def _collect(it):
    return b"".join([c async for c in it])


async def test_put_open_roundtrip(storage):
    n = await storage.put("runs/r1/output/a/b.txt", _chunks(b"hello ", b"world"))
    assert n == 11
    assert await _collect(storage.open("runs/r1/output/a/b.txt")) == b"hello world"
    # overwrite replaces content
    await storage.put("runs/r1/output/a/b.txt", _chunks(b"x"))
    assert await _collect(storage.open("runs/r1/output/a/b.txt")) == b"x"


async def test_list_prefix(storage):
    await storage.put(output_key("r1", "a.txt"), _chunks(b"aa"))
    await storage.put(output_key("r1", "d/b.txt"), _chunks(b"bbb"))
    await storage.put(video_key("r1"), _chunks(b"v"))
    await storage.put(output_key("r2", "c.txt"), _chunks(b"c"))
    got = await storage.list("runs/r1/output/")
    assert sorted(got) == [("runs/r1/output/a.txt", 2), ("runs/r1/output/d/b.txt", 3)]
    assert len(await storage.list("runs/r1")) == 3
    assert await storage.list("runs/nope") == []
    await storage.delete_prefix("runs/r1")
    assert await storage.list("runs/r1") == []
    assert len(await storage.list("runs/r2")) == 1
    await storage.delete_prefix("runs/missing")


async def test_key_traversal_rejected(storage):
    for bad in ["../x", "/abs", "a/../x", "a/..", "", "C:/x", "a\\..\\x"]:
        with pytest.raises(ValueError):
            await storage.put(bad, _chunks(b"x"))
        with pytest.raises(ValueError):
            await _collect(storage.open(bad))
    with pytest.raises(ValueError):
        await storage.list("../")
    with pytest.raises(ValueError):
        await storage.delete_prefix("../")


def test_key_helpers():
    assert output_key("r", "x/y") == "runs/r/output/x/y"
    assert video_key("r") == "runs/r/video.mp4"


async def test_tmp_named_object_is_listed(storage):
    await storage.put("runs/r1/output/build.tmp", _chunks(b"abc"))
    assert await storage.list("runs/r1/output") == [("runs/r1/output/build.tmp", 3)]


async def test_long_filename_and_no_temp_leftovers(storage, tmp_path):
    name = "n" * 200 + ".txt"
    await storage.put(f"runs/r1/output/{name}", _chunks(b"z"))
    assert await _collect(storage.open(f"runs/r1/output/{name}")) == b"z"
    assert list((tmp_path / "store" / ".incoming").iterdir()) == []
    with pytest.raises(ValueError):
        await storage.put(".incoming/x", _chunks(b"x"))


async def test_delete_prefix_raises_on_failure(storage, monkeypatch):
    await storage.put("runs/r1/output/a.txt", _chunks(b"a"))

    def fake_rmtree(path, onerror=None, **kw):
        onerror(None, str(path), (PermissionError, PermissionError("in use"), None))

    monkeypatch.setattr("core.storage.local.shutil.rmtree", fake_rmtree)
    with pytest.raises(OSError, match="in use"):
        await storage.delete_prefix("runs/r1")


@pytest.mark.parametrize("part", ["a:b", "CON", "aux.txt", "nul", "COM1.log", "lpt9", "a.", "a ", "a<b", "a>b",
                                  'a"b', "a|b", "a?b", "a*b", "a\x01b"])
async def test_non_portable_names_rejected(storage, part):
    """Windows renames or maps these, so the stored file would not match its row."""
    with pytest.raises(ValueError):
        await storage.put(output_key("r1", f"d/{part}"), _chunks(b"x"))
    assert await storage.list("runs/r1") == []


async def test_portable_names_accepted(storage):
    for name in ["a.tar.gz", ".hidden", "console.txt", "com10", "report 10-30.csv", "ünï.txt"]:
        await storage.put(output_key("r1", name), _chunks(b"x"))
    assert len(await storage.list("runs/r1")) == 6


async def test_open_offsets_across_chunks(storage):
    from core.storage.local import CHUNK

    data = bytes(i % 251 for i in range(CHUNK * 2 + 123))
    await storage.put("runs/r1/video.mp4", _chunks(data))
    key = "runs/r1/video.mp4"
    assert await _collect(storage.open(key)) == data
    assert await _collect(storage.open(key, 2, 5)) == data[2:6]
    assert await _collect(storage.open(key, 2)) == data[2:]
    # end falls in the middle of the second read chunk
    assert await _collect(storage.open(key, 10, CHUNK + 7)) == data[10 : CHUNK + 8]
    assert await _collect(storage.open(key, CHUNK, CHUNK)) == data[CHUNK : CHUNK + 1]


async def test_copy(storage):
    await storage.put("users/u/blobs/b1", _chunks(b"ab", b"cd"))
    assert await storage.copy("users/u/blobs/b1", "runs/r/input/d/x.txt") == 4
    assert await _collect(storage.open("runs/r/input/d/x.txt")) == b"abcd"
    await storage.put("users/u/blobs/b2", _chunks(b"z"))
    assert await storage.copy("users/u/blobs/b2", "runs/r/input/d/x.txt") == 1  # replaces
    assert await _collect(storage.open("runs/r/input/d/x.txt")) == b"z"
    with pytest.raises(FileNotFoundError):
        await storage.copy("users/u/blobs/none", "runs/r/input/y.txt")
    assert sorted(k for k, _ in await storage.list("runs")) == ["runs/r/input/d/x.txt"]
