#!/bin/bash
# scripts/server.sh start|stop|restart — serveur en arrière-plan (pid dans data/server.pid, log dans data/server.log)
cd "$(dirname "$0")/.."
running() { [ -f data/server.pid ] && kill -0 "$(cat data/server.pid)" 2>/dev/null; }
stop() {
  if running; then
    kill "$(cat data/server.pid)"
    for _ in $(seq 50); do running || break; sleep 0.1; done
  fi
  rm -f data/server.pid
}
start() {
  running && return   # déjà lancé, peut-être encore en train de démarrer
  mkdir -p data
  nohup node --import tsx server/main.ts > data/server.log 2>&1 &
  echo $! > data/server.pid
}
case "$1" in
  stop) stop ;;
  restart) stop; start ;;
  *) start ;;
esac
