#!/usr/bin/env bash
# 双击本文件 = 以「汉化模式」启动 Antigravity（带 --remote-debugging-port=0）
set -u; UID_NUM="$(id -u)"; PORT_FILE="$HOME/Library/Application Support/Antigravity/DevToolsActivePort"
pause_tty() { [ -t 0 ] && { read -n 1 -s -r -p "按任意键关闭此窗口…"; echo; }; }
if pgrep -u "$UID_NUM" -x Antigravity >/dev/null 2>&1; then
  if [ -s "$PORT_FILE" ] && pgrep -u "$UID_NUM" -f 'Antigravity\.app/Contents/MacOS/Antigravity .*--remote-debugging-port' >/dev/null 2>&1; then
    P="$(head -n 1 "$PORT_FILE" 2>/dev/null | tr -d '[:space:]')"
    [ -n "$P" ] && [ "$P" -gt 0 ] 2>/dev/null && { echo "✓ Antigravity 已在汉化模式下运行（端口 ${P}）。"; exit 0; }
  fi
  echo "▶ 正在退出普通模式 Antigravity…"; osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1
  for _ in $(seq 1 30); do pgrep -u "$UID_NUM" -x Antigravity >/dev/null 2>&1 || break; sleep 1; done
  pgrep -u "$UID_NUM" -x Antigravity >/dev/null 2>&1 && { echo "❌ 未能退出，请手动 Cmd+Q 后重试。"; pause_tty; exit 1; }
fi
[ -f "$PORT_FILE" ] && [ ! -L "$PORT_FILE" ] && rm -f "$PORT_FILE" 2>/dev/null || true
echo "▶ 以汉化模式启动 Antigravity…"
open -a Antigravity --args --remote-debugging-port=0 || { echo "❌ 启动失败，请确认已安装 Antigravity.app。"; pause_tty; exit 1; }
for _ in $(seq 1 40); do [ -s "$PORT_FILE" ] && break; sleep 0.5; done
[ -s "$PORT_FILE" ] && echo "✅ 调试端口已开启，后台注入器将在数秒内完成汉化。" || { echo "⚠️ 未检测到 DevToolsActivePort"; pause_tty; }
