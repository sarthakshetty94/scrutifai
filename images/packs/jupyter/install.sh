#!/bin/bash
# Jupyter Notebook: Notebooks that mix code, results and text, in the browser.
. /packs/lib.sh

# jupyter_core is installed again inside the environment because pip counts a system copy as present.
/opt/pyenv/bin/pip install --no-cache-dir notebook==7.6.6
/opt/pyenv/bin/pip install --no-cache-dir --ignore-installed jupyter_core
/opt/pyenv/bin/jupyter --version
chmod -R a+rX /opt/pyenv

pack_done
