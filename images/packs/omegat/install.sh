#!/bin/bash
# OmegaT: A translation memory tool for translators (Java).
. /packs/lib.sh

apt_install default-jre
fetch omegat zip 6a99d1f86787b3ec92011b47d8bbd847d85f46ece70b4c6aad637c58eb6af6e9 \
    https://downloads.sourceforge.net/project/omegat/OmegaT%20-%20Standard/OmegaT%206.1.1/OmegaT_6.1.1_Without_JRE.zip
cat > /usr/local/bin/omegat <<'SH'
#!/bin/sh
exec java -jar /opt/omegat/OmegaT.jar "$@"
SH
chmod 755 /usr/local/bin/omegat

pack_done
