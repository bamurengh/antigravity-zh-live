#!/usr/bin/env python3
"""Antigravity 汉化 — 只读健康诊断工具（提供安全加固的 MiniWS 与本地页面校验）。"""

import argparse, base64, errno, hashlib, http.client, json, os, plistlib, re, select, socket, stat, struct, sys, time
from pathlib import Path
from urllib.parse import urlsplit

SCRIPT_DIR = Path(__file__).parent.resolve()
DICT_FILE, OBSERVER_PLUS_FILE = SCRIPT_DIR / "dict.json", SCRIPT_DIR / "observer_plus.js"
DEVTOOLS_PORT_FILE = Path.home() / "Library/Application Support/Antigravity/DevToolsActivePort"
_WS_GUID, _LOOPBACK, _LOCAL = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11", frozenset(("127.0.0.1", "localhost", "::1")), frozenset(("app", "vscode-file", "file"))
_BAD_PATH_RE = re.compile(r"[\r\n\s\x00-\x1f]")

def read_port_safe(path=DEVTOOLS_PORT_FILE):
    fd = os.open(str(path), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode): raise OSError("非普通文件")
        port = int(os.read(fd, 64).splitlines()[0].strip())
        if not (1 <= port <= 65535): raise ValueError(f"非法端口: {port}")
        return port
    finally: os.close(fd)

def is_antigravity_page(target):
    """严格筛选本地 Antigravity 页面，杜绝外部网站及伪造域名被注入。"""
    if not isinstance(target, dict) or target.get("type") != "page": return False
    p = urlsplit((target.get("url") or "").strip()); sc = p.scheme.lower()
    return sc in _LOCAL or (sc in ("http", "https") and (p.hostname or "").lower() in _LOOPBACK)

def verify_cdp_version(info):
    if not isinstance(info, dict) or not any(k in str(info.get("Browser") or "") for k in ("Chrome", "Electron", "Antigravity")): return False
    ws = info.get("webSocketDebuggerUrl")
    if ws:
        p = urlsplit(str(ws))
        if p.scheme not in ("ws", "wss") or (p.hostname or "").lower() not in _LOOPBACK: return False
    return True

def cdp_http_json(port, path, timeout=3):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try: conn.request("GET", path); r = conn.getresponse(); raw = r.read(); return json.loads(raw) if r.status == 200 else None
    finally: conn.close()


class MiniWS:
    """安全加固的零依赖本机 CDP WebSocket（仅允许回环主机，完整校验 RFC 6455）。"""

    MAX_HANDSHAKE_BYTES, MAX_FRAME_BYTES = 64 * 1024, 32 * 1024 * 1024

    def __init__(self, host, port, path, timeout=6):
        if str(host).lower() not in _LOOPBACK: raise ValueError(f"拒绝非回环地址: {host}")
        if not isinstance(port, int) or not (1 <= port <= 65535): raise ValueError(f"非法端口: {port}")
        if not isinstance(path, str) or not path.startswith("/") or _BAD_PATH_RE.search(path): raise ValueError("非法 WebSocket 路径")
        self.sock = socket.create_connection((host, port), timeout=timeout)
        try:
            try: self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            except OSError: pass
            key = base64.b64encode(os.urandom(16)).decode("ascii"); hh = f"[{host}]" if ":" in host else host
            self.sock.sendall(f"GET {path} HTTP/1.1\r\nHost: {hh}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode("ascii"))
            buf, dl = bytearray(), time.monotonic() + timeout
            while b"\r\n\r\n" not in buf:
                if len(buf) > self.MAX_HANDSHAKE_BYTES: raise ConnectionError("握手头过大")
                rem = dl - time.monotonic()
                if rem <= 0: raise socket.timeout("握手超时")
                self.sock.settimeout(rem); chunk = self.sock.recv(4096)
                if not chunk: raise ConnectionError("握手关闭")
                buf.extend(chunk)
            sep = buf.index(b"\r\n\r\n"); lines = bytes(buf[:sep]).decode("latin-1").split("\r\n")
            if len(lines[0].split()) < 2 or lines[0].split()[1] != "101": raise ConnectionError(f"握手失败: {lines[0]}")
            hdrs = {k.strip().lower(): v.strip() for l in lines[1:] if ":" in l for k, v in (l.split(":", 1),)}
            if hdrs.get("sec-websocket-accept") != base64.b64encode(hashlib.sha1((key + _WS_GUID).encode()).digest()).decode(): raise ConnectionError("Accept 校验失败")
            self.sock.settimeout(timeout); self._timeout, self._buf, self._seq, self.pending_events = timeout, bytearray(buf[sep + 4:]), 0, []
        except Exception: self.close(); raise

    def _read(self, n, dl=None):
        while len(self._buf) < n:
            if dl is not None:
                rem = dl - time.monotonic()
                if rem <= 0: raise socket.timeout("读取超时")
                self.sock.settimeout(rem)
            chunk = self.sock.recv(max(4096, min(65536, n - len(self._buf))))
            if not chunk: raise ConnectionError("连接断开")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n]); del self._buf[:n]; return out

    @staticmethod
    def _mask(d, m): n = len(d); return (int.from_bytes(d, "big") ^ int.from_bytes((m * ((n + 3) // 4))[:n], "big")).to_bytes(n, "big") if n else b""

    def _send(self, op, data):
        n, m = len(data), os.urandom(4)
        self.sock.sendall(bytes([0x80 | op, 0x80 | (n if n < 126 else (126 if n < 65536 else 127))]) + (b"" if n < 126 else struct.pack(">H" if n < 65536 else ">Q", n)) + m + (self._mask(data, m) if n else b""))

    def _recv_json(self, dl):
        pay, skip = bytearray(), False
        while True:
            b0, b1 = self._read(2, dl); fin, op, masked, n = bool(b0 & 0x80), b0 & 0x0F, bool(b1 & 0x80), b1 & 0x7F
            if n in (126, 127): n = struct.unpack(">H" if n == 126 else ">Q", self._read(2 if n == 126 else 8, dl))[0]
            if (op >= 8 and (not fin or n > 125)) or n > self.MAX_FRAME_BYTES: raise ConnectionError("非法 WS 帧")
            m = self._read(4, dl) if masked else None; d = self._read(n, dl)
            if m and d: d = self._mask(d, m)
            if op == 0x9: self._send(0xA, d[:125])
            elif op == 0x8: raise ConnectionError("连接关闭")
            elif op == 0x2: skip, pay = not fin, bytearray()
            elif op in (0x1, 0x0):
                if op == 0x1: skip, pay = False, bytearray()
                if skip: skip = not fin
                else:
                    if len(pay) + len(d) > self.MAX_FRAME_BYTES: raise ConnectionError("分片过大")
                    pay.extend(d)
                    if fin:
                        try: return json.loads(pay.decode("utf-8", errors="replace"))
                        except ValueError: return None

    def fileno(self): return self.sock.fileno()
    def drain_events(self, max_events=128):
        evs, self.pending_events = self.pending_events, []
        try:
            for _ in range(max_events):
                if not self._buf and not select.select([self.sock], [], [], 0.0)[0]: break
                msg = self._recv_json(time.monotonic() + 0.5)
                if isinstance(msg, dict) and "method" in msg: evs.append(msg)
        finally:
            try: self.sock.settimeout(self._timeout)
            except OSError: pass
        return evs

    def call(self, method, params=None, timeout=None):
        eff = self._timeout if timeout is None else timeout; dl = (time.monotonic() + eff) if eff else None
        try:
            if eff: self.sock.settimeout(eff)
            self._seq += 1; rid = self._seq
            self._send(0x1, json.dumps({"id": rid, "method": method} if params is None else {"id": rid, "method": method, "params": params}, separators=(",", ":")).encode("utf-8"))
            while True:
                msg = self._recv_json(dl)
                if not isinstance(msg, dict): continue
                if msg.get("id") == rid:
                    if "error" in msg: raise RuntimeError(f"CDP 错误: {msg['error']}")
                    return msg.get("result", {})
                if "method" in msg:
                    if len(self.pending_events) >= 64: del self.pending_events[:32]
                    self.pending_events.append(msg)
        finally:
            try: self.sock.settimeout(self._timeout)
            except OSError: pass

    def evaluate(self, expression, timeout=None):
        res = self.call("Runtime.evaluate", {"expression": expression, "returnByValue": True, "awaitPromise": False}, timeout).get("result", {})
        if res.get("subtype") == "error": raise RuntimeError(res.get("description", "JS 执行错误"))
        return res.get("value")

    def close(self):
        for fn in (lambda: self.sock.sendall(bytes([0x88, 0x80]) + os.urandom(4)), self.sock.close):
            try: fn()
            except Exception: pass
_COV_JS = (
    "(()=>{const cn=new Set(),en=new Set(),ae=new Set();let at=0,ac=0;const P='#__agy_metrics_host,code,pre,svg,script,style,kbd,samp,[class*=\"language-\"]',ST=new Set(['SCRIPT','STYLE','CODE','PRE','TEXTAREA','SVG','INPUT','SELECT','OPTION','KBD','SAMP']);"
    "for(const a of ['placeholder','title','aria-label','data-tooltip'])for(const e of document.querySelectorAll('['+a+']')){if(e.closest(P))continue;const v=(e.getAttribute(a)||'').trim();if(v.length<2||!/[A-Za-z\\u4e00-\\u9fa5]/.test(v))continue;at++;if(/[\\u4e00-\\u9fa5]/.test(v))ac++;else ae.add(v.slice(0,48));}"
    "const all=document.querySelectorAll('*');for(const e of all){if(ST.has(e.tagName)||e.isContentEditable||e.closest(P+',textarea,[contenteditable=\"true\"]'))continue;for(const n of e.childNodes){if(n.nodeType!==3)continue;const t=(n.textContent||'').trim();if(t.length<2||!/[A-Za-z\\u4e00-\\u9fa5]/.test(t))continue;(/[\\u4e00-\\u9fa5]/.test(t)?cn:en).add(t.slice(0,48));}}"
    "return JSON.stringify({cn:cn.size,en:en.size,enS:[...en].slice(0,60),at,ac,ae:[...ae].slice(0,15),els:all.length});})()"
)


def run_diagnostics(as_json=False):
    items = []
    def add(lv, title, detail="", fix=""):
        items.append({"level": lv, "title": title, "detail": detail, "fix": fix})
        if not as_json:
            print(f"{ {'ok': '✅', 'warn': '⚠️ ', 'fail': '❌', 'info': '• '}[lv] } {title}")
            if detail: print("\n".join(f"     {s}" for s in str(detail).splitlines()))
            if fix and lv in ("warn", "fail"): print(f"     ↳ {fix}")
    v = sys.version_info; add("ok" if v >= (3, 8) else "fail", f"Python {v.major}.{v.minor}.{v.micro}", sys.executable)
    try: DICT_FILE.open("rb").read(1); add("ok", "脚本目录可读", str(SCRIPT_DIR))
    except PermissionError as e: add("fail", f"目录受 TCC 拦截: {SCRIPT_DIR}", f"errno={e.errno}", "运行 bash deploy_to_launchagent.sh")
    except OSError as e: add("warn", "脚本目录异常", str(e))
    app = next((p for p in (Path("/Applications/Antigravity.app"), Path.home() / "Applications/Antigravity.app") if p.exists()), None)
    if app:
        try: add("ok", f"Antigravity {plistlib.loads((app / 'Contents/Info.plist').read_bytes()).get('CFBundleShortVersionString', '未知')}", str(app))
        except Exception: add("ok", "Antigravity 未知", str(app))
    else: add("warn", "未找到 Antigravity.app")
    port = ws = None
    if DEVTOOLS_PORT_FILE.exists():
        try: port = read_port_safe(); add("ok", f"调试端口 {port}")
        except PermissionError as e: add("fail", "端口文件受 TCC 拦截", f"errno={e.errno} ({errno.errorcode.get(e.errno, '?')})")
        except Exception as e: add("fail", "读取调试端口失败", str(e))
    else: add("warn", "DevToolsActivePort 不存在", fix="双击「启动Antigravity（汉化）.command」开启端口")
    if port:
        try:
            info = cdp_http_json(port, "/json/version"); add("ok" if verify_cdp_version(info) else "fail", f"CDP {(info or {}).get('Browser', '?')}")
            targets = cdp_http_json(port, "/json/list") or []; pages = [t for t in targets if is_antigravity_page(t)]
            add("ok" if pages else "warn", f"发现 {len(pages)} 个本地页面（总目标 {len(targets)}）")
            if pages:
                mp = next((p for p in pages if (p.get("url") or "").startswith(("http://", "https://"))), pages[0])
                ws = MiniWS("127.0.0.1", port, f"/devtools/page/{mp['id']}"); add("ok", "WebSocket 握手成功", f"/devtools/page/{mp['id']}")
        except Exception as e: add("fail", "CDP 连接失败", f"{type(e).__name__}: {e}")
    try: d = json.loads(DICT_FILE.read_text(encoding="utf-8-sig")); add("ok", f"词典可用：{sum(1 for k in d if not k.startswith('_'))} 条", json.dumps(d.get("_meta"), ensure_ascii=False))
    except Exception as e: add("fail", "dict.json 解析失败", str(e))
    try: src = OBSERVER_PLUS_FILE.read_text(encoding="utf-8"); add("ok" if "%%DICT%%" in src else "fail", f"引擎 {OBSERVER_PLUS_FILE.name}", f"{len(src)} 字节｜sha256 {hashlib.sha256(src.encode()).hexdigest()[:12]}")
    except Exception as e: add("fail", f"引擎读取失败: {e}")
    if ws:
        try:
            st = json.loads(ws.evaluate("JSON.stringify({in:!!window.__agy_zh_injected,st:window.__agy_zh_stats||null,en:window.__agy_zh_enabled!==false})"))
            add("ok" if st["in"] else "warn", f"注入状态={'已注入' if st['in'] else '未注入'}（引擎={(st['st'] or {}).get('engine', '-')}｜开关={st['en']}）", json.dumps(st["st"], ensure_ascii=False) if st["in"] else "")
            cov = json.loads(ws.evaluate(_COV_JS)); tot = cov["cn"] + cov["en"]; pct = 100.0 * cov["cn"] / tot if tot else 0.0
            ui_en = [s for s in cov["enS"] if len(s) <= 80 and "\n" not in s and not s.startswith(("/", "~", "http", ".", "#", "//"))]
            add("ok" if pct >= 70 else ("warn" if pct >= 40 else "fail"), f"文本覆盖率 {pct:.1f}%（中 {cov['cn']} / 英 {cov['en']}｜元素 {cov['els']}）")
            if cov["at"]: add("ok" if 100 * cov["ac"] / cov["at"] >= 70 else "warn", f"属性覆盖率 {100.0 * cov['ac'] / cov['at']:.1f}%（{cov['ac']}/{cov['at']}）")
            if ui_en: add("info", "未汉化 UI 样例", "\n".join(ui_en[:10]))
            if cov["ae"]: add("info", "未汉化属性样例", "\n".join(cov["ae"][:8]))
        except Exception as e: add("warn", "页面探测失败", f"{type(e).__name__}: {e}")
        finally: ws.close()
    fails, warns = sum(i["level"] == "fail" for i in items), sum(i["level"] == "warn" for i in items)
    if as_json: print(json.dumps({"items": items, "failures": fails, "warnings": warns}, ensure_ascii=False, indent=2))
    else: print(f"\n结论：{'链路完全健康' if not fails and not warns else f'{fails} 项失败，{warns} 项警告'}")
    return 1 if fails else 0

if __name__ == "__main__": ap = argparse.ArgumentParser(description="Antigravity 汉化 · 只读健康诊断"); ap.add_argument("--json", action="store_true"); sys.exit(run_diagnostics(as_json=ap.parse_args().json))
