#!/usr/bin/env bash
# Antigravity 汉化 v0.5.0 — 一键安装 / 同步部署到 LaunchAgent
set -euo pipefail; umask 077
SRC="$(cd "$(dirname "$0")" && pwd)"; DST="$HOME/.antigravity-zh"; LABEL="local.antigravity-zh"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"; UID_NUM="$(id -u)"; PROC_DST="[Pp]ython[0-9.]* ${DST}/run_observer_plus\.py"; PROC_ALL="[Pp]ython[0-9.]* (${DST}|${SRC})/run_observer_plus\.py"; FLAG=""
for a in "$@"; do
  case "$a" in
    --no-metrics|--metrics-only) [ -n "$FLAG" ] && [ "$FLAG" != "$a" ] && { echo "❌ --no-metrics 与 --metrics-only 不能同时指定"; exit 1; }; FLAG="$a" ;;
    -h|--help) echo "用法: bash deploy_to_launchagent.sh [--no-metrics | --metrics-only]"; exit 0 ;;
    *) echo "❌ 未知参数: $a"; exit 1 ;;
  esac
done
PY_BIN=""
for c in /usr/bin/python3 "$(command -v python3 2>/dev/null || true)" /opt/homebrew/bin/python3 /usr/local/bin/python3; do
  [ -n "$c" ] && [ -x "$c" ] && "$c" -c 'import sys; raise SystemExit(sys.version_info < (3, 8))' 2>/dev/null && { PY_BIN="$c"; break; }
done
[ -n "$PY_BIN" ] || { echo "❌ 未找到 Python 3.8+"; exit 1; }
mkdir -p "$DST" "$HOME/Library/LaunchAgents"; chmod 700 "$DST"; chmod +x "$SRC"/*.command "$SRC"/*.sh 2>/dev/null || true

"$PY_BIN" - "$SRC" "$DST" "$PLIST" "$LABEL" "$PY_BIN" "$FLAG" <<'PY'
import json, os, plistlib, shutil, sys, time
from pathlib import Path
src, dst, plist, label, py, flag = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4], sys.argv[5], sys.argv[6]
bk = dst / f"backup-{time.strftime('%Y%m%d-%H%M%S')}"
for f in ("dict.json", "observer_plus.js", "doctor.py", "run_observer_plus.py"):
    if (dst / f).is_file(): bk.mkdir(exist_ok=True); shutil.copy2(dst / f, bk / f)
    shutil.copy2(src / f, dst / f); os.chmod(dst / f, 0o600)
if plist.is_file(): bk.mkdir(exist_ok=True); shutil.copy2(plist, bk / f"{label}.plist")
for old in sorted([p for p in dst.glob("backup-*") if p.is_dir()], key=lambda p: p.name, reverse=True)[3:]: shutil.rmtree(old, ignore_errors=True)
data = plistlib.loads(plist.read_bytes()) if plist.exists() else {"Label": label, "RunAtLoad": True, "KeepAlive": True}
prog = [py, str(dst / "run_observer_plus.py"), "--log", str(dst / "translate.log")] + ([flag] if flag else [])
data.update(ProgramArguments=prog, ProcessType="Background", LowPriorityIO=True, Nice=10, ThrottleInterval=5, StandardOutPath="/dev/null", StandardErrorPath=str(dst / "translate.err.log"))
plist.write_bytes(plistlib.dumps(data)); os.chmod(plist, 0o600)
print(f"已同步（{sum(1 for k in json.loads((dst / 'dict.json').read_text(encoding='utf-8-sig')) if not k.startswith('_'))} 条词典）→ {' '.join(prog)}")
PY

launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
for _ in $(seq 1 15); do pgrep -u "$UID_NUM" -f "$PROC_ALL" >/dev/null 2>&1 || break; sleep 0.2; done
if pgrep -u "$UID_NUM" -f "$PROC_ALL" >/dev/null 2>&1; then pkill -u "$UID_NUM" -f "$PROC_ALL" 2>/dev/null || true; sleep 0.4; fi
: > "$DST/translate.err.log"; ERR="$(mktemp)"; trap 'rm -f "${ERR:-}"' EXIT; RC=0
launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>"$ERR" || launchctl load -w "$PLIST" 2>>"$ERR" || { RC=1; echo "⚠️ launchctl 错误："; sed 's/^/  /' "$ERR" | head -4; }
for _ in $(seq 1 15); do pgrep -u "$UID_NUM" -f "$PROC_DST" >/dev/null 2>&1 && break; sleep 0.2; done; sleep 0.5
pgrep -u "$UID_NUM" -fl "$PROC_DST" && echo on > "$SRC/.agyzh-state" || { RC=1; echo "⚠️ 未见后台进程（请在登录项允许后台运行）"; }
tail -8 "$DST/translate.log" 2>/dev/null || true
if [ -s "$DST/translate.err.log" ]; then tail -5 "$DST/translate.err.log"; fi
exit "$RC"
