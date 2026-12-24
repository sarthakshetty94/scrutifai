#!/bin/bash
# DB Browser for SQLite: Creates, views and edits SQLite database files.
. /packs/lib.sh

apt_install sqlitebrowser

pack_done "$(apt_version sqlitebrowser)"
