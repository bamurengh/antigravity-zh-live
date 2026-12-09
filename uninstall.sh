#!/usr/bin/env bash
# Antigravity 汉化 v0.5.0 — 一键完整卸载脚本（支持 --keep-dict）
set -euo pipefail; umask 077
SRC="$(cd "$(dirname "$0")" && pwd)"; DST="$HOME/.antigravity-zh"; LABEL="local.antigravity-zh"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"; UID_NUM="$(id -u)"; PROC_PAT="[Pp]ython[0-9.]* ${DST}/run_observer_plus\.py"; KEEP=0
for a in "$@"; do
  case "$a" in --keep-dict) KEEP=1 ;; -h|--help) echo "用法: bash uninstall.sh [--keep-dict]"; exit 0 ;; *) echo "❌ 未知参数: $a"; exit 1 ;; esac
done
[ "$KEEP" -eq 1 ] && [ -f "$DST/dict.json" ] && { BK="$HOME/Desktop/antigravity-zh-dict-backup-$(date +%Y%m%d-%H%M%S).json"; cp "$DST/dict.json" "$BK" && chmod 600 "$BK"; echo " ✓ 词典已备份至: $BK"; }
launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
for _ in $(seq 1 10); do pgrep -u "$UID_NUM" -f "$PROC_PAT" >/dev/null 2>&1 || break; sleep 0.2; done
pgrep -u "$UID_NUM" -f "$PROC_PAT" >/dev/null 2>&1 && pkill -u "$UID_NUM" -f "$PROC_PAT" 2>/dev/null || true
PY_BIN="$(command -v python3 2>/dev/null || echo /usr/bin/python3)"
[ -x "$PY_BIN" ] && [ -f "$DST/run_observer_plus.py" ] && "$PY_BIN" "$DST/run_observer_plus.py" --uninstall 2>/dev/null || true
rm -f "$PLIST" "$SRC/.agyzh-state"
[ -d "$DST" ] && [ ! -L "$DST" ] && rm -rf "$DST"
echo "✅ 卸载完成！完全退出（Cmd+Q）并从 Dock 重启 Antigravity 即可关闭调试端口。"
