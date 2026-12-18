#!/bin/zsh
# Launch VISION
cd "$(dirname "$0")"

MODEL=${VISION_MODEL:-gemini-3.5-flash-lite}

[ -d node_modules ] || npm install

PORT=${PORT:-7777}
( sleep 1.5
  # Own app window, so VISION never shares a window with the pages it controls.
  if [ -d "/Applications/Google Chrome.app" ]; then open -na "Google Chrome" --args --app="http://localhost:$PORT" --window-size=1400,900
  else open "http://localhost:$PORT"; fi ) &

exec node server.js
