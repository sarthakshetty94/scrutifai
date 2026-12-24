#!/bin/bash
# PlantUML: Draws UML and other diagrams from text (Java).
. /packs/lib.sh

apt_install default-jre graphviz
fetch plantuml file e9bc9e6b2eb715e8c0c929f3dcb5fc1923be13f37599b09c293c66d354e88686 \
    https://github.com/plantuml/plantuml/releases/download/v1.2026.10/plantuml-1.2026.10.jar
cat > /usr/local/bin/plantuml <<'SH'
#!/bin/sh
exec java -jar /opt/plantuml/plantuml.jar "$@"
SH
chmod 755 /usr/local/bin/plantuml

pack_done
