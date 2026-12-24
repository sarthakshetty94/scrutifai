# Kdenlive 26.08: import clips, put them on the timeline, render MP4, save the project

Checked on 26.08.3 in the open Kdenlive window with a 4 second clip. The render wrote H.264 video and AAC audio.
Open Kdenlive with the desktop_open_app tool, command `kdenlive`. It takes 10 to 40 seconds and the window fits the 1280 px screen.
See known-failures if preview-window error dialogs appear.

1. Import: Media > Add Media > Add Clip or Folder... Click the Name field in the dialog (it opens in /home/agent/Videos with nothing focused), type the full path of the file and press Enter. The clip appears in the Project Bin.
2. If a bar in the Project Bin asks "Switch to clip (clip1.mp4) profile HD 720p 25 fps (1280x720, 25fps)?", click Switch. The project then matches the clip.
3. Timeline: drag the clip from the Project Bin onto the V1 video track. Drop it where you want it to start.
4. Media > Add Media also has Add Color Clip..., Add Image Sequence..., Add Title Clip... and Add Template Title...
5. Render: the Render button in the toolbar (Ctrl+Return).
   - The Output file starts as /home/agent/Videos/untitled.mp4. Change it to a path in /home/agent/output.
   - The preset MP4-H264/AAC is under Generic (HD for web, mobile devices...). It was selected by default.
   - Click "Render to File". The dialog switches to the Job Queue tab and shows "Rendering finished".
   - An 11 second timeline rendered in about 1 second.
6. Save the project: Ctrl+S, type the full path ending in .kdenlive, press Enter. The dialog starts in /home/agent/Videos.

Check the render from Bash:

```bash
ffprobe -v error -show_entries stream=codec_name,width,height -show_entries format=duration -of compact /home/agent/output/video.mp4
```

The render covers the whole timeline from 0, including empty space before the first clip (here a clip dropped a little right of 0 gave 5.4 s for a 4 s clip). Place the first clip at the start.
