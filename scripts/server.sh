#!/bin/bash
# scripts/server.sh start|stop|restart — serveur en arrière-plan (pid dans data/server.pid, log dans data/server.log)
cd "$(dirname "$0")/.."
stop() { [ -f data/server.pid ] && kill "$(cat data/server.pid)" 2>/dev/null; rm -f data/server.pid; sleep 1; }
start() { mkdir -p data; nohup node --import tsx server/main.ts > data/server.log 2>&1 & echo $! > data/server.pid; }
case "$1" in
  stop) stop ;;
  restart) stop; start ;;
  *) start ;;
esac
