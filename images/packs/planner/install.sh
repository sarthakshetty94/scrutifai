#!/bin/bash
# Planner: A project planner with Gantt charts and resources.
. /packs/lib.sh

apt_install planner

pack_done "$(apt_version planner)"
