#!/bin/bash
# OpenFOAM: Command-line solvers for fluid dynamics (CFD).
. /packs/lib.sh

curl -fsSL -o /tmp/openfoam.asc https://dl.openfoam.com/pubkey.gpg
echo "e6ddd89ed33131a4fc63460cb131ae7416a2a0062b590f4237121598626edf86  /tmp/openfoam.asc" | sha256sum -c --quiet - \
    || die "the OpenFOAM signing key is not the one this pack pins"
mkdir -p /etc/apt/keyrings
gpg --dearmor -o /etc/apt/keyrings/openfoam.gpg /tmp/openfoam.asc
echo 'deb [signed-by=/etc/apt/keyrings/openfoam.gpg] https://dl.openfoam.com/repos/deb trixie main' \
    > /etc/apt/sources.list.d/openfoam.list
apt_install openfoam2512-default

pack_done
