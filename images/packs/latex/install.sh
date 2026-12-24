#!/bin/bash
# TeX Live (LaTeX): The LaTeX typesetting system for papers, theses and books.
. /packs/lib.sh

apt_install texlive-latex-recommended

pack_done "$(apt_version texlive-latex-recommended)"
