#!/bin/bash
# Biology tools: Sequence alignment and evolutionary trees: MAFFT, MUSCLE, Clustal Omega, IQ-TREE, PhyML, SeaView, Jalview and Biopython.
. /packs/lib.sh

apt_install default-jre clustalo phyml
fetch mafft deb b8298e379bcd244be0e12f325461d863b93571da78c4499c2a2e4c252679c9de \
    https://mafft.cbrc.jp/alignment/software/mafft_7.526-1_amd64.deb
fetch muscle file 318abeb951d786a3e2532714cc81ad3b3d8f79a2b517dc31316eeb5b694db2bc \
    https://github.com/rcedgar/muscle/releases/download/v5.3/muscle-linux-x86.v5.3
launcher muscle /opt/muscle/muscle
fetch iqtree tar eb47d5e28c992d9b7abf61f94dcecde7897c6f36f8ddca1282bdc09f0e1d2457 \
    https://github.com/iqtree/iqtree3/releases/download/v3.1.4/iqtree-3.1.4-Linux.tar.gz
launcher iqtree3 /opt/iqtree/bin/iqtree3
launcher iqtree2 /opt/iqtree/bin/iqtree3
launcher iqtree /opt/iqtree/bin/iqtree3
fetch seaview tar e39b227063f6f6c65a7b6b1fbb17e9a0029ace1b0758d60378b997a2c73a9c67 \
    https://doua.prabi.fr/software/seaview_data/seaview5-64.tgz
launcher seaview /opt/seaview/seaview
fetch jalview tar a87ce51fb200533e3c33627956697ec3adc38a302dcdbb6fb4c0dba6bef2525a \
    https://www.jalview.org/downloads/installers/release/jalview-2_11_5_1-unix-java_11.tar.gz
launcher jalview /opt/jalview/bin/jalview.sh
/opt/pyenv/bin/pip install --no-cache-dir biopython==1.88
# Jalview's launcher takes a kernel name with "microsoft" in it (Docker Desktop's WSL kernel) for Windows and looks
# for java.exe, so that branch is turned off.
sed -i 's/^  elif uname -r | grep -i microsoft | grep -i wsl >\/dev\/null; then # WSL$/  elif false; then # WSL (off: see the pack)/' \
    /opt/jalview/bin/jalview.sh
grep -q 'elif false; then # WSL' /opt/jalview/bin/jalview.sh
# Jalview settings: at start it opens an example file and a News window and asks jalview.org for news,
# questionnaires, database links and web services. The settings file in home/ turns all of that off.

pack_done
