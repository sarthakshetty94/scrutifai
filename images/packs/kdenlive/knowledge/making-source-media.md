# Kdenlive: make the source media with ImageMagick and ffmpeg first

Kdenlive edits files that already exist. Create the title cards, clips, music and voice in Bash, then import them.
Checked on Kdenlive 26.08.3 and ImageMagick 7.1: each command wrote a valid file (clip1.mp4 was H.264 1280 x 720).

```bash
mkdir -p /home/agent/files && cd /home/agent/files

# title card image. -font picks a clear bold font; the default font also works now.
convert -size 1280x720 xc:"#1b4f8a" -gravity center -fill white -font DejaVu-Sans-Bold -pointsize 72 -annotate 0 "ScrutifAI" card1.png

# 4 second clip from the image
ffmpeg -v error -y -loop 1 -i card1.png -t 4 -r 25 -c:v libx264 -pix_fmt yuv420p clip1.mp4

# 8 second tone with a 1 second fade in and out, as simple music
ffmpeg -v error -y -f lavfi -i "sine=frequency=220:duration=8" -af "afade=t=in:d=1,afade=t=out:st=7:d=1" music.wav

# spoken voice-over with the flite text-to-speech filter
ffmpeg -v error -y -f lavfi -i "flite=text='Solar panels turn sunlight into power':voice=slt" voice.wav
```

- Fonts for `-font`: DejaVu-Sans and DejaVu-Sans-Bold, Helvetica. List all with `convert -list font`.
- Use the same size and 25 fps for every clip. Kdenlive offers to match the project profile to the first clip you import.
- The Python module `pyttsx3` is not installed. Use the flite filter above for speech.
- Keep sources in /home/agent/files. Deliverables go to /home/agent/output.
