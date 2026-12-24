#!/bin/bash
# R: The R language for statistics and graphics.
. /packs/lib.sh

apt_key cran.asc 97f2481b3a9352bc48034efebc3489833d3a76ba7946cb6537a81c022dec3c91 \
    "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0xBA4EE5DE858FFFA7CFD8563908FC7B745769E9E4"
echo 'deb [signed-by=/etc/apt/keyrings/cran.asc] https://cloud.r-project.org/bin/linux/debian trixie-cran46/' \
    > /etc/apt/sources.list.d/cran.list
# r-base-dev brings the compilers, so install.packages() can build packages from source.
apt_install r-base r-base-dev

pack_done "$(apt_version r-base)"
