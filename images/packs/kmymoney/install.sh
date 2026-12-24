#!/bin/bash
# KMyMoney: A personal finance manager.
. /packs/lib.sh

apt_install kmymoney

pack_done "$(apt_version kmymoney)"
