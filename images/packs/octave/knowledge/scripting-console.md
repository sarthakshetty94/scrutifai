# GNU Octave 9: run a script inside the open window

Open Octave with the desktop_open_app tool, command `octave --gui`.

The Command Window is the main panel.
Write the script to /home/agent/scripts/step1.m, click in the Command Window, and type one line:

```matlab
run('/home/agent/scripts/step1.m')
```

- Figures open in their own window and update as the script runs. Put `drawnow` after plotting so the figure shows before the script ends.
- Variables stay in the Workspace panel after the run. Start each script with `clear; close all;` to avoid leftovers from the last step.
