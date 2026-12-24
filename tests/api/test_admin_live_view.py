"""The view-only RFB filter (api/rfb_view_only.py). The admin live-view socket is tested in hosted/tests."""

import struct

import pytest

from api.rfb_view_only import ViewOnlyFilter, ViewOnlyViolation

VERSION = b"RFB 003.008\n"
NONE = b"\x01"
INIT_EXCLUSIVE = b"\x00"
PIXEL_FORMAT = bytes([0, 0, 0, 0]) + bytes(range(16))
ENCODINGS = bytes([2, 0]) + struct.pack(">H", 2) + struct.pack(">ii", 0, -223)
UPDATE = bytes([3, 1]) + struct.pack(">HHHH", 0, 0, 1280, 800)
KEY = bytes([4, 1, 0, 0]) + struct.pack(">I", 0x61)
POINTER = bytes([5, 1]) + struct.pack(">HH", 10, 20)
CUT = bytes([6, 0, 0, 0]) + struct.pack(">i", 5) + b"hello"
RESIZE = bytes([251, 0]) + struct.pack(">HH", 800, 600) + bytes([1, 0]) + bytes(16)
XVP_REBOOT = bytes([250, 0, 1, 3])
CONTINUOUS = bytes([150, 1]) + struct.pack(">HHHH", 0, 0, 1280, 800)
FENCE = bytes([248, 0, 0, 0]) + struct.pack(">I", 1) + bytes([2]) + b"ab"

HANDSHAKE = VERSION + NONE + INIT_EXCLUSIVE
MESSAGES = PIXEL_FORMAT + ENCODINGS + KEY + POINTER + CUT + RESIZE + XVP_REBOOT + UPDATE + CONTINUOUS + FENCE
ALLOWED = VERSION + NONE + b"\x01" + PIXEL_FORMAT + ENCODINGS + UPDATE + CONTINUOUS + FENCE


# -- the filter --------------------------------------------------------------------------------------


def test_filter_keeps_picture_drops_input():
    assert ViewOnlyFilter().feed(HANDSHAKE + MESSAGES) == ALLOWED


def test_filter_byte_by_byte():
    f = ViewOnlyFilter()
    assert b"".join(f.feed(bytes([b])) for b in HANDSHAKE + MESSAGES) == ALLOWED


def test_filter_vnc_auth_response_passes():
    f = ViewOnlyFilter()
    response = bytes(range(16))
    assert f.feed(VERSION + b"\x02" + response + b"\x01" + KEY + UPDATE) == VERSION + b"\x02" + response + b"\x01" + UPDATE


def test_filter_extended_clipboard_dropped():
    f = ViewOnlyFilter()
    cut = bytes([6, 0, 0, 0]) + struct.pack(">i", -4) + b"\x00\x00\x00\x01"
    assert f.feed(HANDSHAKE + cut + UPDATE) == VERSION + NONE + b"\x01" + UPDATE


@pytest.mark.parametrize(
    "data",
    [
        b"RFB 003.003\n",  # 3.3: the server picks security, so the client's next bytes cannot be told apart
        VERSION + b"\x13",  # VeNCrypt
        HANDSHAKE + bytes([255, 0, 0, 0]) + bytes(8),  # QEMU messages: unknown, fail closed
        HANDSHAKE + bytes([7]),
    ],
)
def test_filter_refuses_what_it_cannot_parse(data):
    with pytest.raises(ViewOnlyViolation):
        ViewOnlyFilter().feed(data)
