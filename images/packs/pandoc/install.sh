#!/bin/bash
# Pandoc: Converts documents between Markdown, Word, HTML, LaTeX and more.
. /packs/lib.sh

fetch pandoc deb dedb81f20345b76d7168ba551d90abceb707977fece789a79874094fe3833915 \
    https://github.com/jgm/pandoc/releases/download/3.14/pandoc-3.14-1-amd64.deb

pack_done
