#!/usr/bin/env bash
# Regenerates the small synthetic films in test/fixtures (all ffmpeg test patterns, a few KB each).
# The outputs are committed, so tests and CI don't need ffmpeg; run this only to change a fixture.
# Usage: scripts/make-fixtures.sh
set -euo pipefail
cd "$(dirname "$0")/../test/fixtures"

TMP="$(mktemp -d)"
trap 'rm -r "$TMP"' EXIT

ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }
VIDEO=(-f lavfi -i "testsrc2=size=320x180:rate=24")
TONE=(-f lavfi -i "sine=frequency=440:sample_rate=48000")
# Small, bit-exact files: no encoder tags or creation times, so regenerating doesn't churn git.
CLEAN=(-map_metadata -1 -fflags +bitexact -flags:v +bitexact -flags:a +bitexact)
H264=(-c:v libx264 -preset veryfast -crf 40 -pix_fmt yuv420p -g 24)

# A film in its own folder: one subtitle beside it, another (and a duplicate) in Subs/.
mkdir -p "Quiet Short (2021)/Subs"
ff "${VIDEO[@]}" "${TONE[@]}" -t 6 "${H264[@]}" -c:a aac -b:a 32k -ac 1 "${CLEAN[@]}" -movflags +faststart \
  "Quiet Short (2021)/Quiet Short (2021).mp4"
cat > "Quiet Short (2021)/Quiet Short (2021).en.srt" <<'EOF'
1
00:00:00,500 --> 00:00:05,500
Hello from the subtitles
EOF
cat > "Quiet Short (2021)/Subs/Quiet Short (2021).es.srt" <<'EOF'
1
00:00:00,500 --> 00:00:05,500
Hola desde los subtítulos
EOF
cp "Quiet Short (2021)/Quiet Short (2021).en.srt" "Quiet Short (2021)/Subs/English.srt"

# Matroska with a built-in text subtitle track and two chapters.
cat > "$TMP/chapters.txt" <<'EOF'
;FFMETADATA1
[CHAPTER]
TIMEBASE=1/1000
START=0
END=3000
title=Opening
[CHAPTER]
TIMEBASE=1/1000
START=3000
END=6000
title=Ending
EOF
cat > "$TMP/embedded.srt" <<'EOF'
1
00:00:00,500 --> 00:00:05,500
Built into the file
EOF
ff "${VIDEO[@]}" "${TONE[@]}" -i "$TMP/embedded.srt" -i "$TMP/chapters.txt" -t 6 \
  -map 0:v -map 1:a -map 2:s -map_chapters 3 "${H264[@]}" -c:a aac -b:a 32k -ac 1 -c:s srt \
  -metadata:s:s:0 language=eng -map_metadata:g -1 -fflags +bitexact -flags:v +bitexact -flags:a +bitexact \
  "Chaptered Film (2022).mkv"

# Codecs Chrome can't play: AC3 sound (picture is fine), and Xvid-era MPEG-4 Part 2 video.
ff "${VIDEO[@]}" "${TONE[@]}" -t 3 "${H264[@]}" -c:a ac3 -b:a 96k -ac 2 "${CLEAN[@]}" "Test Pattern AC3 (2020).mkv"
ff "${VIDEO[@]}" "${TONE[@]}" -t 3 -c:v mpeg4 -q:v 20 -c:a aac -b:a 32k -ac 1 "${CLEAN[@]}" "Old Xvid Film (1999).mkv"

# Long enough to resume (resume needs > 30 s watched and > 60 s left); a still picture, no sound, so it stays tiny.
ff -f lavfi -i "smptebars=size=320x180:rate=1" -t 150 -c:v libx264 -preset veryfast -crf 45 -pix_fmt yuv420p -g 150 \
  "${CLEAN[@]}" -movflags +faststart "Long Walk (2019).mp4"

# Not a film at all.
echo "Just some notes." > notes.txt

du -ah . | sort -k2
