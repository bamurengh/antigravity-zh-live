#!/usr/bin/env python3
"""
Antigravity 汉化 — 健康诊断工具（doctor）
==========================================
只读体检工具：不修改任何脚本、词典或 Antigravity 的运行状态。

用法:
    python3 doctor.py              # 完整体检（只读）
    python3 doctor.py --json       # 以 JSON 输出，便于脚本消费

它会逐层检查汉化链路的每个环节，并对已确认的故障给出可执行的修复建议：
    [1] 运行环境      python3 路径 / 版本、脚本目录可读性
    [2] Antigravity   App 是否存在、版本、是否在运行
    [3] 调试端口      DevToolsActivePort 是否可读（macOS TCC 常见故障点）
    [4] CDP HTTP      /json/version、/json/list 是否可达
    [5] CDP WebSocket 握手是否成功（只握手、不注入）
    [6] 资源文件      dict.json 结构、observer_plus.js 是否就绪
    [7] 注入状态      页面是否已注入、用的哪个引擎、开关状态
    [8] 覆盖率        实时的中文/英文 UI 串统计，量化「翻不全」的程度
"""

import argparse
import base64
import errno
import hashlib
import http.client
import json
import os
import re
import select
import socket
import struct
import sys
import time
from pathlib import Path

SCRIPT_DIR = Path(__file__).parent.resolve()
DICT_FILE = SCRIPT_DIR / "dict.json"
OBSERVER_PLUS_FILE = SCRIPT_DIR / "observer_plus.js"

APP_SUPPORT = Path.home() / "Library" / "Application Support" / "Antigravity"
DEVTOOLS_PORT_FILE = APP_SUPPORT / "DevToolsActivePort"
APP_CANDIDATES = [
    Path("/Applications/Antigravity.app"),
    Path.home() / "Applications" / "Antigravity.app",
]

CJK_RE = re.compile(r"[\u4e00-\u9fa5]")
ASCII_WORD_RE = re.compile(r"[A-Za-z]")


# ============================================================
# 输出helper
# ============================================================

class Report:
    def __init__(self, as_json=False):
        self.items = []
        self.as_json = as_json

    def add(self, level, title, detail="", fix=""):
        self.items.append({"level": level, "title": title, "detail": detail, "fix": fix})
        if not self.as_json:
            icon = {"ok": "✅", "warn": "⚠️ ", "fail": "❌", "info": "• "}[level]
            print(f"{icon} {title}")
            if detail:
                for line in str(detail).split("\n"):
                    print(f"     {line}")
            if fix and level in ("warn", "fail"):
                for line in str(fix).split("\n"):
                    print(f"     ↳ {line}")

    def section(self, name):
        if not self.as_json:
            print(f"\n── {name} ──")

    @property
    def failures(self):
        return [i for i in self.items if i["level"] == "fail"]

    @property
    def warnings(self):
        return [i for i in self.items if i["level"] == "warn"]


# ============================================================
# 极简 WebSocket（比原版更稳健：处理分片、ping、CDP 事件帧）
# ============================================================

class MiniWS:
    MAX_HANDSHAKE_BYTES = 64 * 1024
    MAX_FRAME_BYTES = 32 * 1024 * 1024

    def __init__(self, host, port, path, timeout=6):
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            try:
                self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            except OSError:
                pass
            self.sock.settimeout(timeout)
            self.sock.connect((host, port))
            key = base64.b64encode(os.urandom(16)).decode("ascii")
            req = (
                f"GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\n"
                "Upgrade: websocket\r\nConnection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
            )
            self.sock.sendall(req.encode("ascii"))
            buf = bytearray()
            deadline = time.monotonic() + timeout
            while True:
                sep = buf.find(b"\r\n\r\n")
                if sep != -1:
                    break
                if len(buf) > self.MAX_HANDSHAKE_BYTES:
                    raise ConnectionError("WebSocket 握手响应头过大")
                rem = deadline - time.monotonic()
                if rem <= 0:
                    raise socket.timeout("WebSocket 握手超时")
                self.sock.settimeout(rem)
                chunk = self.sock.recv(4096)
                if not chunk:
                    raise ConnectionError("握手期间连接被关闭")
                buf.extend(chunk)
            header = bytes(buf[:sep])
            status = header.split(b"\r\n", 1)[0]
            status_parts = status.split()
            if len(status_parts) < 2 or status_parts[1] != b"101":
                raise ConnectionError(f"WebSocket 握手失败: {status.decode(errors='replace')}")
            self.sock.settimeout(timeout)
            self._timeout = timeout
            self._buf = bytearray(buf[sep + 4:])
            self._seq = 0
            self.pending_events = []
        except Exception:
            try:
                self.sock.close()
            except Exception:
                pass
            raise

    def _read(self, n, deadline=None):
        if n == 0:
            return b""
        while len(self._buf) < n:
            if deadline is not None:
                rem = deadline - time.monotonic()
                if rem <= 0:
                    raise socket.timeout("WebSocket 读取超时")
                self.sock.settimeout(rem)
            chunk = self.sock.recv(max(4096, min(65536, n - len(self._buf))))
            if not chunk:
                raise ConnectionError("连接已断开")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    @staticmethod
    def _mask_bytes(data, mask):
        """利用大整数位运算对整段载荷高速异或掩码（纯标准库，较逐字节循环快数十倍）。"""
        n = len(data)
        if not n:
            return b""
        rep = (mask * ((n + 3) // 4))[:n]
        return (int.from_bytes(data, "big") ^ int.from_bytes(rep, "big")).to_bytes(n, "big")

    def _send_frame(self, opcode, data):
        frame = bytearray([0x80 | opcode])
        n = len(data)
        if n < 126:
            frame.append(0x80 | n)
        elif n < 65536:
            frame.append(0x80 | 126)
            frame.extend(struct.pack(">H", n))
        else:
            frame.append(0x80 | 127)
            frame.extend(struct.pack(">Q", n))
        mask = os.urandom(4)
        frame.extend(mask)
        if n:
            frame.extend(self._mask_bytes(data, mask))
        self.sock.sendall(frame)

    def send(self, text):
        self._send_frame(0x1, text.encode("utf-8"))

    def recv_text(self, deadline=None):
        """收完整的一条文本消息：规范回显 ping→pong，拼接分片，真正跳过二进制消息。"""
        payload = bytearray()
        in_binary = False
        while True:
            b0, b1 = self._read(2, deadline)
            fin = b0 & 0x80
            opcode = b0 & 0x0F
            masked = b1 & 0x80
            length = b1 & 0x7F
            if length == 126:
                length = struct.unpack(">H", self._read(2, deadline))[0]
            elif length == 127:
                length = struct.unpack(">Q", self._read(8, deadline))[0]
            if length > self.MAX_FRAME_BYTES:
                raise ConnectionError(f"WebSocket 单帧超过上限 ({length} 字节)")
            mask = self._read(4, deadline) if masked else None
            data = self._read(length, deadline)
            if mask and data:
                data = self._mask_bytes(data, mask)
            if opcode == 0x9:                      # ping → 按 RFC 6455 回显载荷的 pong
                self._send_frame(0xA, data[:125])
                continue
            if opcode == 0xA:                      # pong
                continue
            if opcode == 0x8:                      # close
                return None
            if opcode == 0x2:                      # binary → 丢弃并跳过后续分片
                in_binary = not fin
                payload.clear()
                continue
            if opcode == 0x1:                      # text
                in_binary = False
                payload = bytearray(data)
            elif opcode == 0x0:                    # continuation
                if in_binary:
                    if fin:
                        in_binary = False
                    continue
                if len(payload) + len(data) > self.MAX_FRAME_BYTES:
                    raise ConnectionError("WebSocket 分片消息超过上限")
                payload.extend(data)
            else:
                continue
            if fin:
                return payload.decode("utf-8", errors="replace")

    def fileno(self):
        return self.sock.fileno()

    def _push_event(self, msg):
        if len(self.pending_events) >= 64:
            del self.pending_events[:32]
        self.pending_events.append(msg)

    def drain_events(self):
        """非阻塞读取所有已到达的 CDP 事件（不阻塞主循环）；若对端已关闭则抛出 ConnectionError。"""
        events = list(self.pending_events)
        self.pending_events.clear()
        try:
            while True:
                if not self._buf:
                    r, _, _ = select.select([self.sock], [], [], 0.0)
                    if not r:
                        break
                raw = self.recv_text(deadline=time.monotonic() + 0.5)
                if raw is None:
                    raise ConnectionError("WebSocket 对端已关闭")
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                if "method" in msg:
                    events.append(msg)
        finally:
            try:
                self.sock.settimeout(self._timeout)
            except OSError:
                pass
        return events

    def call(self, method, params=None, timeout=None):
        """发送通用 CDP 方法并等待对应 id 响应，途中顺带缓存入站事件。"""
        eff_timeout = self._timeout if timeout is None else timeout
        deadline = (time.monotonic() + eff_timeout) if eff_timeout else None
        try:
            if eff_timeout:
                self.sock.settimeout(eff_timeout)
            self._seq += 1
            req_id = self._seq
            payload = {"id": req_id, "method": method}
            if params is not None:
                payload["params"] = params
            self.send(json.dumps(payload, separators=(",", ":")))
            while True:
                raw = self.recv_text(deadline)
                if raw is None:
                    raise ConnectionError("页面在返回结果前关闭了连接")
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                if msg.get("id") == req_id:
                    if "error" in msg:
                        raise RuntimeError(f"CDP 错误: {msg['error']}")
                    return msg.get("result", {})
                if "method" in msg:
                    self._push_event(msg)
        finally:
            try:
                self.sock.settimeout(self._timeout)
            except OSError:
                pass

    def evaluate(self, expression, timeout=None):
        eff_timeout = self._timeout if timeout is None else timeout
        deadline = (time.monotonic() + eff_timeout) if eff_timeout else None
        try:
            if eff_timeout:
                self.sock.settimeout(eff_timeout)
            self._seq += 1
            req_id = self._seq
            self.send(json.dumps({
                "id": req_id, "method": "Runtime.evaluate",
                "params": {"expression": expression, "returnByValue": True, "awaitPromise": False},
            }, separators=(",", ":")))
            # 只等到 id==req_id 的那条响应；缓存 CDP 事件供事件驱动循环消费，并受整体 deadline 约束避免事件洪峰导致永不返回
            while True:
                raw = self.recv_text(deadline)
                if raw is None:
                    raise ConnectionError("页面在返回结果前关闭了连接")
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                if msg.get("id") == req_id:
                    if "error" in msg:
                        raise RuntimeError(f"CDP 错误: {msg['error']}")
                    res = msg.get("result", {}).get("result", {})
                    if res.get("subtype") == "error":
                        raise RuntimeError(res.get("description", "JS 执行错误"))
                    return res.get("value")
                if "method" in msg:
                    self._push_event(msg)
        finally:
            try:
                self.sock.settimeout(self._timeout)
            except OSError:
                pass

    def close(self):
        try:
            self.sock.sendall(bytes([0x88, 0x80]) + os.urandom(4))
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


# ============================================================
# 链路各环节
# ============================================================

def check_environment(rep):
    rep.section("1. 运行环境")
    v = sys.version_info
    if v >= (3, 8):
        rep.add("ok", f"Python {v.major}.{v.minor}.{v.micro}", sys.executable)
    else:
        rep.add("fail", f"Python 版本过低: {v.major}.{v.minor}",
                fix="升级到 Python 3.8+（macOS 自带 3.9 即可）")

    # 脚本目录可读性（TCC 最常挡的就是 Downloads / Desktop / Documents）
    try:
        with open(DICT_FILE, "rb") as f:
            f.read(1)
        rep.add("ok", "脚本目录可读", f"{SCRIPT_DIR}")
    except PermissionError as e:
        rep.add("fail", f"脚本目录不可读：{SCRIPT_DIR}",
                f"errno={e.errno} ({errno.errorcode.get(e.errno, '?')})",
                fix="这是 macOS TCC 拦截（EPERM），典型报错为 "
                    "\"can't open file ...: [Errno 1] Operation not permitted\"。\n"
                    "原因：由「快捷指令 / LaunchAgent / 后台守护」拉起进程时，"
                    "Downloads 目录属于受保护位置。\n"
                    "修复：运行 bash deploy_to_launchagent.sh 部署到 ~/.antigravity-zh（非受保护目录），"
                    "或给发起方（终端.app 等）授予「完全磁盘访问权限」。")
    except OSError as e:
        rep.add("warn", "脚本目录读取异常", str(e))


def check_antigravity_app(rep):
    rep.section("2. Antigravity 安装")
    found = None
    for p in APP_CANDIDATES:
        if p.exists():
            found = p
            break
    if not found:
        rep.add("warn", "未在常见位置找到 Antigravity.app",
                detail="已检查: " + ", ".join(str(p) for p in APP_CANDIDATES),
                fix="若装在别处，属正常；只要 App 能运行且暴露调试端口即可。")
        return None

    version = "未知"
    plist = found / "Contents" / "Info.plist"
    try:
        import plistlib
        with open(plist, "rb") as f:
            version = plistlib.load(f).get("CFBundleShortVersionString", "未知")
    except Exception as e:
        rep.add("warn", "无法读取 App 版本", str(e))
    rep.add("ok", f"Antigravity {version}", str(found))
    return version


def read_port_file(rep):
    rep.section("3. 调试端口（DevToolsActivePort）")
    if not DEVTOOLS_PORT_FILE.exists():
        rep.add("warn", "DevToolsActivePort 不存在",
                detail=str(DEVTOOLS_PORT_FILE),
                fix="Antigravity 未运行，或未开启调试端口。2.34+ 请双击「启动Antigravity（汉化）.command」启动（带 --remote-debugging-port=0）。")
        return None
    try:
        text = DEVTOOLS_PORT_FILE.read_text().strip()
    except PermissionError as e:
        rep.add("fail", "DevToolsActivePort 不可读（TCC 拦截）",
                detail=f"errno={e.errno} ({errno.errorcode.get(e.errno, '?')})",
                fix="给发起方授予「完全磁盘访问权限」：\n"
                    "系统设置 → 隐私与安全性 → 完全磁盘访问权限 → 加入快捷指令/终端。\n"
                    "授予后需要完全退出并重启该 App 才生效。")
        return None
    except OSError as e:
        rep.add("fail", "读取 DevToolsActivePort 失败", str(e))
        return None

    lines = text.split("\n")
    try:
        port = int(lines[0])
    except (ValueError, IndexError):
        rep.add("fail", "DevToolsActivePort 内容异常", repr(text[:120]))
        return None
    rep.add("ok", f"调试端口 {port}", f"文件内容首行 = {lines[0]}")
    return port


def is_antigravity_page(target):
    """筛选 Antigravity 主界面页面，排除 DevTools、扩展与空白占位页。"""
    if target.get("type") != "page":
        return False
    url = (target.get("url") or "").strip()
    if not url:
        return False
    blocked_prefixes = ("data:", "about:", "devtools://", "chrome://", "chrome-extension://", "view-source:")
    if url.startswith(blocked_prefixes):
        return False
    allowed_prefixes = (
        "http://127.0.0.1", "http://localhost", "http://[::1]",
        "https://127.0.0.1", "https://localhost", "https://[::1]",
        "app://", "vscode-file://", "file://",
    )
    if url.startswith(allowed_prefixes):
        return True
    title = target.get("title") or ""
    return "Antigravity" in title


def cdp_http(rep, port):
    rep.section("4. CDP HTTP 接口")
    for path in ("/json/version", "/json/list"):
        conn = None
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=4)
            conn.request("GET", path)
            resp = conn.getresponse()
            raw = resp.read()
        except Exception as e:
            rep.add("fail", f"GET {path} 失败", f"{type(e).__name__}: {e}",
                    fix="确认 Antigravity 仍在运行，且端口未被防火墙/其它进程占用。")
            return None
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
        if path == "/json/version":
            try:
                info = json.loads(raw)
                rep.add("ok", "CDP 可用", f"{info.get('Browser', '?')} / 协议 {info.get('Protocol-Version', '?')}")
            except ValueError:
                rep.add("warn", "/json/version 非 JSON", raw[:120].decode(errors="replace"))
        else:
            try:
                targets = json.loads(raw)
            except ValueError:
                rep.add("fail", "/json/list 非 JSON", raw[:120].decode(errors="replace"))
                return None
            pages = [t for t in targets if is_antigravity_page(t)]
            other = [t for t in targets if not is_antigravity_page(t)]
            if not pages:
                rep.add("warn", "没有可注入的 page 目标",
                        detail=f"全部目标 {len(targets)} 个，非 page 类型 {len(other)} 个",
                        fix="等 Antigravity 界面加载完成后再运行诊断（启动后约 3~5 秒）。")
            else:
                rep.add("ok", f"发现 {len(pages)} 个 page 目标",
                        "\n".join(f"{t.get('type')}: {(t.get('title') or '')[:60]} "
                                  f"[{(t.get('url') or '')[:70]}]" for t in pages))
            return pages
    return None


def cdp_ws(rep, port, pages):
    rep.section("5. CDP WebSocket（只握手，不注入）")
    if not pages:
        rep.add("warn", "跳过：没有 page 目标")
        return None
    # 优先选择主应用窗口（http/https），跳过 data:text/html 占位页
    main_page = next((p for p in pages if (p.get("url") or "").startswith(("http://", "https://"))), pages[0])
    tid = main_page["id"]
    try:
        ws = MiniWS("127.0.0.1", port, f"/devtools/page/{tid}")
    except Exception as e:
        rep.add("fail", "WebSocket 握手失败", f"{type(e).__name__}: {e}",
                fix="这是 run_observer_plus.py 注入失败的直接原因。重试并确认端口来自 Antigravity。")
        return None
    rep.add("ok", "WebSocket 握手成功", f"/devtools/page/{tid} ({(main_page.get('title') or '')[:50]})")
    return ws


def check_resources(rep, ws):
    rep.section("6. 资源文件")
    if not DICT_FILE.exists():
        rep.add("fail", f"缺少 {DICT_FILE.name}", fix="词典文件缺失，请恢复。")
        return None
    try:
        data = json.loads(DICT_FILE.read_text(encoding="utf-8-sig"))
    except Exception as e:
        rep.add("fail", "dict.json 解析失败", str(e))
        return None
    meta = data.get("_meta")
    entries = {k: v for k, v in data.items() if not k.startswith("_")}
    rep.add("ok", f"词典可用：{len(entries)} 条词条",
            f"_meta = {json.dumps(meta, ensure_ascii=False) if meta else '（无）'}")
    dup = len(data) - len(entries) - (1 if meta else 0)
    if dup:
        rep.add("info", f"另有 {dup} 个下划线开头的保留键")

    for f, label in ((OBSERVER_PLUS_FILE, "翻译引擎"),):
        if not f.exists():
            rep.add("fail", f"{label}未找到：{f.name}")
            continue
        src = f.read_text(encoding="utf-8")
        if "%%DICT%%" not in src:
            rep.add("fail", f"{f.name} 缺少 %%DICT%% 占位符",
                    fix="注入器依赖该占位符写入词典，否则注入内容不含词典。")
        else:
            rep.add("ok", f"{label} {f.name} 就绪",
                    f"{len(src)} 字节｜sha256 {hashlib.sha256(src.encode()).hexdigest()[:12]}")
    return entries


def check_injection(rep, ws, entries):
    rep.section("7. 注入状态")
    if ws is None:
        rep.add("warn", "跳过：没有可用连接")
        return None
    try:
        raw = ws.evaluate("""(() => JSON.stringify({
            injected: !!window.__agy_zh_injected,
            stats: window.__agy_zh_stats || null,
            dictExposed: typeof window.__agy_dict === 'object' && !!window.__agy_dict,
            enabled: window.__agy_zh_enabled === undefined ? null : !!window.__agy_zh_enabled,
            hasUninstall: typeof window.__agy_zh_uninstall === 'function'
        }))()""")
    except Exception as e:
        rep.add("warn", "读取注入状态失败", f"{type(e).__name__}: {e}")
        return None

    st = json.loads(raw)
    if not st["injected"]:
        rep.add("warn", "当前页面尚未注入汉化",
                fix="运行 python3 run_observer_plus.py 注入，或执行 bash deploy_to_launchagent.sh 启动后台守护进程。")
        return st

    engine = (st.get("stats") or {}).get("engine", "observer（旧版）")
    rep.add("ok", f"已注入，引擎 = {engine}",
            json.dumps(st.get("stats"), ensure_ascii=False) if st.get("stats") else "（旧版引擎不暴露统计）")
    rep.add("info", f"开关 __agy_zh_enabled = {st.get('enabled')}"
                    f"｜可反注 __agy_zh_uninstall = {st.get('hasUninstall')}")
    if engine != "observer_plus":
        rep.add("warn", "当前运行的不是 observer_plus 引擎",
                detail="旧版引擎不支持属性重译、短语切分与内置 HUD 小组件。",
                fix="运行 bash deploy_to_launchagent.sh 即可热升级到最新版 observer_plus.js。")
    return st


CODE_PREFIXES = ("window.", "//", "/*", "*", ".", "#", "@", "(function", "html,", "div:",
                 "table", "--", "import ", "export ", "const ", "function ", "var ")
PATH_RE = re.compile(r"^(~|/)[\w./\- ]+$")
FILE_RE = re.compile(r"^[\w.\-]+\.(js|json|ts|tsx|css|md|py|html|ya?ml|toml)$", re.I)
TIME_RE = re.compile(r"^\d+[smhd]$")
DATA_RE = re.compile(r"^[\w.\-]+/[\w.\-]+$")
JS_RE = re.compile(r"^(if|for|while|return|switch|try|catch|class|await|async)\b")
SHELL_RE = re.compile(r"^(python3?|node|npm|pnpm|git|cd|sudo|brew|curl|chmod|ls|cat|echo)\b")
BARE_LITERALS = {"true", "false", "null", "undefined", "NaN"}


def classify_ui(s):
    """把采样到的英文串分成「UI 文案」与「代码/路径/数据」。
    UI 文案才代表汉化覆盖率；把代码和用户数据算进去会严重低估真实覆盖率。"""
    t = s.strip()
    if t in BARE_LITERALS:
        return "code"
    if len(t) > 120 or "\n" in t:
        return "code"
    if t.startswith(CODE_PREFIXES):
        return "code"
    if JS_RE.match(t) or SHELL_RE.match(t):
        return "code"
    if PATH_RE.match(t) or FILE_RE.match(t) or DATA_RE.match(t):
        return "data"
    if TIME_RE.match(t):
        return "data"
    return "ui"


def split_samples(samples):
    ui, other = [], []
    for s in samples:
        (ui if classify_ui(s) == "ui" else other).append(s)
    return ui, other


def check_coverage(rep, ws):
    rep.section("8. 实时翻译覆盖率")
    if ws is None:
        rep.add("warn", "跳过：没有可用连接")
        return None
    try:
        raw = ws.evaluate("""(() => {
          const cn = [], en = [];
          const seenCn = new Set(), seenEn = new Set();
          const ATTRS = ['placeholder','title','aria-label','data-tooltip'];
          const PRUNE_SEL = '#__agy_metrics_host, code, pre, svg, script, style, kbd, samp, [class*="language-"]';
          const SKIP_TEXT_SEL = '#__agy_metrics_host, code, pre, svg, textarea, [contenteditable="true"], [class*="language-"]';
          let attrTotal = 0, attrCn = 0;
          const attrEn = [];
          const seenAttrEn = new Set();
          for (const a of ATTRS) {
            for (const el of document.querySelectorAll('[' + a + ']')) {
              if (el.id === '__agy_metrics_host' || (el.closest && el.closest(PRUNE_SEL))) continue;
              const v = (el.getAttribute(a) || '').trim();
              if (!v || v.length < 2 || !/[A-Za-z\\u4e00-\\u9fa5]/.test(v)) continue;
              attrTotal++;
              if (/[\\u4e00-\\u9fa5]/.test(v)) attrCn++;
              else if (!seenAttrEn.has(v)) { seenAttrEn.add(v); attrEn.push(v.slice(0, 48)); }
            }
          }
          const SKIP = { SCRIPT:1, STYLE:1, CODE:1, PRE:1, TEXTAREA:1, SVG:1, INPUT:1, SELECT:1, OPTION:1, KBD:1, SAMP:1 };
          const allEls = document.querySelectorAll('*');
          for (const el of allEls) {
            if (SKIP[el.tagName] || el.isContentEditable) continue;
            if (el.id === '__agy_metrics_host' || (el.closest && el.closest(SKIP_TEXT_SEL))) continue;
            for (const n of el.childNodes) {
              if (n.nodeType !== 3) continue;
              const t = (n.textContent || '').trim();
              if (!t || t.length < 2 || !/[A-Za-z\\u4e00-\\u9fa5]/.test(t)) continue;
              if (/[\\u4e00-\\u9fa5]/.test(t)) { if (!seenCn.has(t)) { seenCn.add(t); cn.push(t.slice(0,48)); } }
              else if (!seenEn.has(t)) { seenEn.add(t); en.push(t.slice(0,48)); }
            }
          }
          return JSON.stringify({cn: cn.length, en: en.length, enSamples: en.slice(0, 60),
                                 cnSamples: cn.slice(0, 60),
                                 attrTotal: attrTotal, attrCn: attrCn, attrEn: attrEn.slice(0, 15),
                                 totalElements: allEls.length});
        })()""")
    except Exception as e:
        rep.add("warn", "覆盖率采样失败", f"{type(e).__name__}: {e}")
        return None

    cov = json.loads(raw)
    ui_en, other = split_samples(cov["enSamples"])
    ui_cn, _ = split_samples(cov.get("cnSamples", []))
    total = cov["cn"] + cov["en"]
    pct = (100.0 * cov["cn"] / total) if total else 0.0
    ui_total = len(ui_en) + len(ui_cn)
    ui_pct = (100.0 * len(ui_cn) / ui_total) if ui_total else 0.0

    level = "ok" if pct >= 70 else ("warn" if pct >= 40 else "fail")
    rep.add(level, f"去重文本覆盖率 {pct:.1f}%（中文 {cov['cn']} / 英文 {cov['en']}）",
            f"页面元素总数 {cov['totalElements']}｜样例中代码/路径/数据 {len(other)} 条不计入 UI")
    if ui_total:
        lv = "ok" if ui_pct >= 70 else ("warn" if ui_pct >= 40 else "fail")
        rep.add(lv, f"采样 UI 文案覆盖率 {ui_pct:.1f}%（中文 {len(ui_cn)} / 仍英文 {len(ui_en)}）")
    if cov["attrTotal"]:
        apct = 100.0 * cov["attrCn"] / cov["attrTotal"]
        rep.add("ok" if apct >= 70 else "warn",
                f"属性（placeholder/title/aria-label/tooltip）覆盖率 {apct:.1f}%"
                f"（中文 {cov['attrCn']} / 英文 {cov['attrTotal'] - cov['attrCn']}）")
    if ui_en:
        rep.add("info", "仍未汉化的 UI 文案样例",
                "\n".join(ui_en[:15]),
                fix="可将需要汉化的词条补充到 dict.json 后执行 bash deploy_to_launchagent.sh 热更新。")
    if other:
        rep.add("info", f"代码 / 路径 / 用户数据 {len(other)} 条（不应翻译）",
                "\n".join(other[:8]))
    if cov["attrEn"]:
        rep.add("info", "仍为英文的属性样例",
                "\n".join(cov["attrEn"][:10]),
                fix="属性覆盖率低是原版引擎的已知缺陷（未监听 attributes + 元素标记过死），"
                    "增强引擎 observer_plus.js 专门修补了这一点。")
    return cov


# ============================================================

def main():
    ap = argparse.ArgumentParser(description="Antigravity 汉化 · 健康诊断")
    ap.add_argument("--json", action="store_true", help="以 JSON 输出")
    args = ap.parse_args()

    rep = Report(as_json=args.json)
    if not args.json:
        print("=" * 58)
        print("  Antigravity 汉化 · 健康诊断 (doctor)")
        print("  只读检查，不修改任何文件与 App 状态")
        print("=" * 58)

    check_environment(rep)
    check_antigravity_app(rep)
    port = read_port_file(rep)
    pages = cdp_http(rep, port) if port else None
    ws = cdp_ws(rep, port, pages) if port else None
    entries = check_resources(rep, ws)
    check_injection(rep, ws, entries)
    check_coverage(rep, ws)
    if ws:
        ws.close()

    if args.json:
        print(json.dumps({
            "items": rep.items,
            "failures": len(rep.failures),
            "warnings": len(rep.warnings),
        }, ensure_ascii=False, indent=2))
    else:
        print("\n" + "=" * 58)
        if rep.failures:
            print(f"  结论：{len(rep.failures)} 项失败，{len(rep.warnings)} 项警告")
            print("  优先按上面标 ❌ 的「↳」建议处理。")
        elif rep.warnings:
            print(f"  结论：链路可用，{len(rep.warnings)} 项警告（多为可接受的局限）")
        else:
            print("  结论：链路完全健康")
        print("=" * 58)
    return 1 if rep.failures else 0


if __name__ == "__main__":
    sys.exit(main())
