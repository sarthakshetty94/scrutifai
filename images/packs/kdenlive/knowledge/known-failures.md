# Kdenlive 26.08: known failures and what to do instead

- The Render dialog and the Save dialog default to /home/agent/Videos, not /home/agent/output. Change the path every time.
- The Python module `pyttsx3` is missing. The ffmpeg `flite` filter makes speech (see making-source-media).
- Endless "Could not create the video preview window" dialogs, then Kdenlive closes: there is no sound server, and the AppImage forces SDL audio to PulseAudio. Start it with a dummy audio driver instead (checked on 26.08.3, the monitors then work):
  Write /home/agent/scripts/kd.sh:

  ```sh
  this_dir=/opt/kdenlive
  source $this_dir/apprun-hooks/craft-runenv-hook.sh
  source $this_dir/apprun-hooks/linuxdeploy-plugin-qt-hook.sh
  export SDL_AUDIODRIVER=dummy
  exec $this_dir/AppRun.wrapped
  ```

  then start it with `dbus-run-session -- bash /home/agent/scripts/kd.sh`.
  After a crash the start screen offers "Reset config"; click Reset or New From Profile.
- On the first start a Quick Setup page appears. Click Start Editing.
- The render includes empty timeline before the first clip. Put the first clip at 00:00:00.
