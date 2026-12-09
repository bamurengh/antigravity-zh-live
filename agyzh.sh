#!/usr/bin/env bash
# Antigravity 汉化 — 中英开关（用法: bash agyzh.sh [toggle|on|off|status] [--wait]）
set -euo pipefail
LABEL="local.antigravity-zh"; DST="$HOME/.antigravity-zh"; PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"; PROC_PAT="[Pp]ython[0-9.]* ${DST}/run_observer_plus\.py"
STATE_FILE="$(cd "$(dirname "$0")" && pwd)/.agyzh-state"; MODE="toggle"; WAIT=0
for a in "$@"; do
  case "$a" in --wait) WAIT=1 ;; toggle|on|off|status) MODE="$a" ;; *) echo "用法: bash \"$0\" [toggle|on|off|status] [--wait]"; exit 1 ;; esac
done
running() { pgrep -u "$UID_NUM" -f "$PROC_PAT" >/dev/null 2>&1; }
read_st() { [ -f "$STATE_FILE" ] && tr -d '[:space:]' < "$STATE_FILE" || (running && echo on || echo off); }
wait_for() { for _ in $(seq 1 15); do { [ "$1" = up ] && running || [ "$1" = down ] && ! running; } && return 0; sleep 0.2; done; return 1; }
fin() { [ "$WAIT" -eq 1 ] && [ -t 0 ] && { echo; read -n 1 -s -r -p "按任意键关闭此窗口…"; echo; }; exit "$1"; }
[ "$MODE" = toggle ] && { [ "$(read_st)" = on ] && MODE=off || MODE=on; }
case "$MODE" in
  off)
    if running; then launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true; wait_for down || { pkill -u "$UID_NUM" -f "$PROC_PAT" 2>/dev/null || true; wait_for down || { echo "❌ 无法停止后台进程"; fin 1; }; }; fi
    echo off > "$STATE_FILE"; echo "✅ 汉化已暂停。按 Cmd+R 刷新 Antigravity 窗口即恢复纯英文。" ;;
  on)
    [ -f "$PLIST" ] || { echo "❌ 找不到 $PLIST，请先运行 bash deploy_to_launchagent.sh"; fin 1; }
    if ! running; then
      launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true; wait_for down || true
      ERR="$(mktemp)"; trap 'rm -f "${ERR:-}"' EXIT
      launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>"$ERR" || launchctl load -w "$PLIST" 2>>"$ERR" || launchctl kickstart "gui/$UID_NUM/$LABEL" 2>>"$ERR" || true
      wait_for up || { echo "⚠️ launchctl 启动失败："; sed 's/^/  /' "$ERR" | head -3; fin 1; }
    fi
    echo on > "$STATE_FILE"; echo "✅ 汉化已恢复。按 Cmd+R 刷新 Antigravity 窗口生效。" ;;
  status) echo "期望状态: $(read_st)｜实际进程: $(running && echo 运行中 || echo 已停止)" ;;
esac
fin 0
