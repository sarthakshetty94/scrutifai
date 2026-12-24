#!/bin/bash
# OpenStudio: Building energy and daylight modelling, with EnergyPlus and Radiance.
. /packs/lib.sh

# No stable release after 1.8.0 has a Linux installer without an account, so this is the 1.12.0 release candidate,
# the newest public Linux build. Built for Ubuntu 22.04.
fetch openstudio deb a4304fe424d27e305e097766af84aa2953d205e5566cb4285175163944ef8fdc \
    "https://github.com/openstudiocoalition/OpenStudioApplication/releases/download/v1.12.0-rc2/OpenStudioApplication-1.12.0-rc2%2B2c9f7455ef-Ubuntu22.04.deb"
ln -sf /usr/local/openstudioapplication-1.12.0-rc2/EnergyPlus/energyplus /usr/local/bin/energyplus
energyplus --version
openstudio --version

pack_done
