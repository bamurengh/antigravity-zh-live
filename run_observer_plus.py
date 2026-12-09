#!/usr/bin/env python3
"""Antigravity 汉化 — 本机 CDP 后台注入守护进程（macOS kqueue 事件驱动 + 零拷贝 O(1) 遥测）。"""

import argparse, calendar, hashlib, json, os, re, select, signal, stat, sys, time
from collections import OrderedDict
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.resolve()))
from doctor import DEVTOOLS_PORT_FILE, DICT_FILE, MiniWS, cdp_http_json, is_antigravity_page, read_port_safe, verify_cdp_version  # noqa: E402

SCRIPT_DIR = Path(__file__).parent.resolve()
APP_VERSION = "0.5.1"
BRAIN_DIR = Path.home() / ".gemini/antigravity/brain"
MODEL_CONTEXT_LIMITS = [["claude", 200000], ["opus", 200000], ["sonnet", 200000], ["haiku", 200000], ["flash", 256000], ["gpt", 272000], ["neon", 512000]]
DEFAULT_CONTEXT_LIMIT, CONTEXT_CAP_PRESETS = 1000000, [0, 1000000, 512000, 272000, 256000, 200000]
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
_ROUTE_RE = re.compile(r"/c/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})", re.I)
_PROBE_EXPR = "(()=>{const p=String(location.pathname||''),m=p.match(/\\/c\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i),s=window.__agy_zh_stats||{};return JSON.stringify({engine:window.__agy_zh_injected?(s.engine||'observer'):null,version:s.version||null,dictSig:s.dictSig||null,doc:String(performance.timeOrigin||0),convId:m?m[1].toLowerCase():null,hasHud:typeof window.__agy_update_metrics==='function',hidden:!!document.hidden,working:!!window.__agy_hud_working});})()"
_TRANSCRIPT_CACHE, _LAST_DAY = OrderedDict(), ("", 0.0)

def _safe_js(obj): return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029").replace("</", "<\\/")
def _tp_path(cid): return str(BRAIN_DIR / cid / ".system_generated/logs/transcript.jsonl")
def _st_of(p): return (os.stat(p).st_mtime_ns, os.stat(p).st_size) if os.path.exists(p) else None
def infer_context_limit(mid): return next((lim for k, lim in MODEL_CONTEXT_LIMITS if k in (mid or "").lower()), DEFAULT_CONTEXT_LIMIT)
def _try(fn, *a, default=None, **kw):
    try: return fn(*a, **kw)
    except Exception: return default
def _int0(v):
    if type(v) is int: return v if v >= 0 else 0
    if isinstance(v, bool) or v is None: return 0
    try: n = int(v); return n if n >= 0 else 0
    except (ValueError, TypeError): return 0
def format_model_name(mid):
    if not mid: return "未知模型"
    parts = [p for p in str(mid).split("-") if p]
    if not parts: return str(mid)
    suf = ""
    if len(parts) > 1 and parts[-1].lower() in {"minimal", "low", "medium", "high", "xhigh", "max"}:
        e = parts.pop().lower(); suf = " (xHigh)" if e == "xhigh" else f" ({e.capitalize()})"
    return " ".join(p.upper() if p.lower() in ("gpt", "pro") else p.capitalize() for p in parts) + suf
def parse_iso_ts(s):
    global _LAST_DAY
    if type(s) is not str or len(s) < 20: return None
    if s[-1] == "Z" and s[10] == "T":
        day = s[:10]
        try:
            if day != _LAST_DAY[0]: _LAST_DAY = (day, float(calendar.timegm((int(day[:4]), int(day[5:7]), int(day[8:10]), 0, 0, 0))))
            return _LAST_DAY[1] + int(s[11:13]) * 3600 + int(s[14:16]) * 60 + float(s[17:-1])
        except ValueError: pass
    try: s = s.strip(); return datetime.fromisoformat(s[:-1] + "+00:00" if s.endswith("Z") else s).timestamp()
    except ValueError: return None
def _calc_spd(t0, t1, out):
    if t0 is None or t1 is None or out <= 0: return None, None
    raw = t1 - t0
    dt = 0.6 if (0 <= raw < 0.5 and out <= 150) else (raw if 0.5 <= raw <= 600 else None)
    if dt is None: return None, None
    tps = round(out / dt, 1); return (dt, tps) if tps <= 600 else (None, None)
def _turn_sum(out, steps, t_out, t_dt, last_tps, t0, t1):
    avg = round(t_out / t_dt, 1) if t_dt > 0 else last_tps
    dur = round(t1 - t0, 1) if (t0 is not None and t1 is not None and 0 <= t1 - t0 <= 3600) else (round(t_dt, 1) if t_dt > 0 else None)
    return avg, out, steps, dur


class _TranscriptState:
    """单会话真 O(1) 增量状态：封口即累加，无冗余历史字典，原地更新末步零拷贝。"""

    def __init__(self, cid):
        self.cid = cid; self.inode = self.offset = self.mtime_ns = self.size = self.seq = 0
        self.model_raw, self.model_name, self.ctx_limit = "", "未知模型", DEFAULT_CONTEXT_LIMIT
        self.last_in = self.last_cache = self.last_out = self.total_out = self.model_steps = 0
        self.timed_out = self.t_out = self.turn_num = self.turn_steps = self.turn_out = 0
        self.timed_dt = self.t_dt = self.mtime_sec = 0.0
        self.last_tps = self.t_last_tps = self.t_start = self.t_end = self.prev_turn = self.pending = self.metrics = None
        self.recent_steps, self.raw_incomplete = [], False

    def _commit(self, end_ov=None):
        p = self.pending
        if not p: return
        self.pending = None; end = end_ov if end_ov is not None else (p[4] if p[4] is not None else p[7])
        self.t_end = end if end is not None else (p[0] if p[0] is not None else self.t_end)
        dt, tps = _calc_spd(p[0], end, p[1])
        p[8]["dt"], p[8]["tps"] = (round(dt, 1) if dt is not None else None), tps
        if tps is not None: self.timed_out += p[1]; self.timed_dt += dt; self.t_out += p[1]; self.t_dt += dt; self.last_tps = self.t_last_tps = tps

    def feed(self, rec):
        stype, src, status = rec.get("type"), rec.get("source"), rec.get("status")
        is_user = stype == "USER_INPUT" or src == "USER_EXPLICIT"
        is_model = src == "MODEL" and ("input_tokens" in rec or "output_tokens" in rec)
        has_tools = bool(is_model and (rec.get("tool_calls") or "tool_calls" in (rec.get("truncated_fields") or ())))
        ts = parse_iso_ts(rec.get("created_at")) if (is_user or is_model or self.pending) else None
        if is_user:
            if self.pending: self._commit(self.pending[4] if (self.pending[3] or self.pending[4] is not None) else self.pending[7])
            if self.turn_steps > 0: self.prev_turn = _turn_sum(self.turn_out, self.turn_steps, self.t_out, self.t_dt, self.t_last_tps, self.t_start, self.t_end)
            self.turn_num += 1; self.turn_steps = self.turn_out = self.t_out = 0; self.t_dt, self.t_last_tps, self.t_end, self.t_start = 0.0, None, None, ts
        elif is_model:
            if self.pending: self._commit(ts if (not self.pending[3] and self.pending[4] is None) else None)
            self.model_steps += 1; self.turn_steps += 1; m = rec.get("model")
            if type(m) is str and m and m != self.model_raw:
                self.model_raw = "".join(c for c in m[:100] if c >= " ")
                self.model_name, self.ctx_limit = format_model_name(self.model_raw), infer_context_limit(self.model_raw)
            v_in, v_ca, v_out = rec.get("input_tokens"), rec.get("cache_read_tokens"), rec.get("output_tokens")
            in_t, ca_t, out_t = (v if (type(v) is int and v >= 0) else _int0(v) for v in (v_in, v_ca, v_out))
            self.last_in, self.last_cache, self.last_out = in_t, ca_t, out_t; self.total_out += out_t; self.turn_out += out_t
            if self.t_start is None and ts is not None: self.t_start = ts
            ri = rec.get("step_index"); sidx = ri if (type(ri) is int and ri >= 0) else self.seq
            ent = {"step": sidx, "label": f"第{max(1, self.turn_num)}轮·{self.turn_steps}", "kind": "工具" if has_tools else "回复", "ctx": in_t + ca_t, "out": out_t, "dt": None, "tps": None}
            self.recent_steps.append(ent)
            if len(self.recent_steps) > 550: del self.recent_steps[:-500]
            self.pending = [ts, out_t, status, has_tools, None, False, False, None, ent]
        elif self.pending and ts is not None:
            p = self.pending
            if p[3]:
                if stype == "GENERIC": p[4], p[6] = ts, True
                elif not p[6] and p[4] is None: p[4] = ts
            elif not p[5]: p[4] = ts
            p[5] = True
        self.raw_incomplete = not (is_model and src == "MODEL" and status == "DONE" and not has_tools); self.seq += 1

    def snapshot(self, mtime):
        self.mtime_sec = mtime
        if self.model_steps == 0: return None
        to, td, tto, ttd, lt, tlt, te = self.timed_out, self.timed_dt, self.t_out, self.t_dt, self.last_tps, self.t_last_tps, self.t_end
        if self.pending:
            p = self.pending; end = p[4]
            if end is None and not p[5] and p[2] == "DONE": p[7] = p[7] if p[7] is not None else mtime; end = p[7]
            te = end if end is not None else (p[0] if p[0] is not None else te)
            dt, tps = _calc_spd(p[0], end, p[1]); p[8]["dt"], p[8]["tps"] = (round(dt, 1) if dt is not None else None), tps
            if tps is not None: to += p[1]; td += dt; tto += p[1]; ttd += dt; lt = tlt = tps
        avg = round(to / td, 1) if td > 0 else None
        if self.turn_steps > 0: lt_avg, lt_out, lt_steps, lt_dur, cur_tps = *_turn_sum(self.turn_out, self.turn_steps, tto, ttd, tlt or lt, self.t_start, te), tlt
        elif self.prev_turn: lt_avg, lt_out, lt_steps, lt_dur, cur_tps = *self.prev_turn, None
        else: lt_avg, lt_out, lt_steps, lt_dur, cur_tps = (avg or lt), self.last_out, 1, None, None
        return {
            "convId": self.cid, "modelName": self.model_name, "contextLimit": self.ctx_limit,
            "contextTokens": self.last_in + self.last_cache, "inputTokens": self.last_in, "cacheTokens": self.last_cache,
            "lastOutputTokens": self.last_out, "lastTps": lt, "avgTps": avg, "lastTurnAvgTps": lt_avg,
            "lastTurnOutputTokens": lt_out, "lastTurnSteps": lt_steps, "lastTurnDurationSec": lt_dur, "currentTurnTps": cur_tps,
            "totalOutputTokens": self.total_out, "modelSteps": self.model_steps,
            "recentSteps": self.recent_steps[-500:] if len(self.recent_steps) > 500 else self.recent_steps, "updatedAt": int(mtime * 1000),
        }


def parse_transcript_metrics(conv_id, transcript_path, st=None):
    """防符号链接 + os.pread 零缓冲精确增量读取 + 单次整块解码。"""
    ps = str(transcript_path); state = _TRANSCRIPT_CACHE.get(conv_id)
    if st is None: st = _try(os.lstat, ps)
    if not st or not stat.S_ISREG(st.st_mode): return None
    if state and state.mtime_ns == st.st_mtime_ns and state.size == st.st_size and state.inode == st.st_ino:
        _TRANSCRIPT_CACHE.move_to_end(conv_id); return state.metrics
    try: fd = os.open(ps, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError: return None
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode): return None
        if not (state and state.inode == fst.st_ino and fst.st_size >= state.size and fst.st_size > state.offset): state = _TranscriptState(conv_id)
        start = max(0, fst.st_size - 8 * 1024 * 1024) if fst.st_size - state.offset > 32 * 1024 * 1024 else state.offset
        n = max(0, min(fst.st_size - start, 32 * 1024 * 1024)); raw = os.pread(fd, n, start) if n else b""
    except OSError: return None
    finally: os.close(fd)
    new_off = start
    if raw:
        p0, nl = ((raw.find(b"\n") + 1) if (start > state.offset and b"\n" in raw) else 0), raw.rfind(b"\n")
        if nl >= p0:
            new_off, loads = start + nl + 1, json.loads
            for line in raw[p0:nl].decode("utf-8", errors="replace").split("\n"):
                if not line or line.isspace(): continue
                try: rec = loads(line)
                except ValueError: continue
                if type(rec) is dict: state.feed(rec)
    state.inode, state.offset, state.mtime_ns, state.size = fst.st_ino, new_off, fst.st_mtime_ns, fst.st_size
    state.metrics = state.snapshot(fst.st_mtime); _TRANSCRIPT_CACHE[conv_id] = state; _TRANSCRIPT_CACHE.move_to_end(conv_id)
    while len(_TRANSCRIPT_CACHE) > 16: _TRANSCRIPT_CACHE.popitem(last=False)
    return state.metrics


def build_metrics_if_changed(target_conv_id=None, prev_sig=None):
    cid = target_conv_id.lower() if (target_conv_id and _UUID_RE.match(target_conv_id)) else None
    m, wk, mt, sz = None, False, 0, 0
    if cid:
        tp = _tp_path(cid)
        try:
            st = os.lstat(tp); mt, sz = st.st_mtime_ns, st.st_size; m = parse_transcript_metrics(cid, tp, st=st)
            if m: ts = _TRANSCRIPT_CACHE.get(cid); wk = bool(ts and ts.raw_incomplete and (time.time() - ts.mtime_sec) < 45)
        except OSError: pass
    sig = (cid, mt, sz, wk)
    if sig == prev_sig: return None, sig, wk
    if m: m["isWorking"] = wk
    return _safe_js({"targetConvId": cid, "primary": m}), sig, wk


def build_injection_bundle(engine_path, dict_path, metrics_only=False, no_metrics=False):
    raw = json.loads(Path(dict_path).read_text(encoding="utf-8-sig"))
    if not isinstance(raw, dict): raise ValueError("词典顶层必须是 JSON 对象")
    clean = {k.strip(): v for k, v in raw.items() if isinstance(k, str) and isinstance(v, str) and not k.startswith("_") and len(k.strip()) >= 2 and re.search(r"[A-Za-z]", k)}
    djson, src = _safe_js(clean), Path(engine_path).read_text(encoding="utf-8")
    pos = src.rfind("(%%DICT%%);")
    if pos == -1: raise ValueError("引擎缺少末尾 (%%DICT%%);")
    cfg = {"initZh": not metrics_only, "initHud": not no_metrics, "count": len(clean), "limits": {"rules": MODEL_CONTEXT_LIMITS, "defaultLimit": DEFAULT_CONTEXT_LIMIT, "presets": CONTEXT_CAP_PRESETS}}
    sig = hashlib.sha256(f"{djson}|{_safe_js(cfg)}|{hashlib.sha256(src.encode()).hexdigest()[:12]}".encode()).hexdigest()[:8]
    cfg["dictSig"] = sig
    built = f"{src[:pos].replace('%%CFG%%', _safe_js(cfg))}({djson});{src[pos + 11:]}"
    m = re.search(r"ENGINE_VERSION\s*=\s*'([^']+)'", built)
    return {"script": built, "entries_count": len(clean), "want_ver": m.group(1) if m else None, "dict_sig": sig, "engine_stamp": _st_of(engine_path), "dict_stamp": _st_of(dict_path)}


class _Pool:
    """本机 CDP WebSocket 复用池 + macOS kqueue 零轮询内核事件等待器。"""

    def __init__(self): self._ws, self._kq, self._vn, self._fp = {}, select.kqueue(), {}, {}
    def drop_ws(self, tid): (it := self._ws.pop(tid, None)) and it[1].close()
    def _drop_vn(self, p): (fd := self._vn.pop(p, None)) is not None and (self._fp.pop(fd, None), _try(os.close, fd))
    def eval(self, port, tid, expr, timeout=10):
        it = self._ws.get(tid)
        if it and it[0] == port:
            try: return it[1].evaluate(expr, timeout)
            except Exception: self.drop_ws(tid)
        elif it: self.drop_ws(tid)
        ws = MiniWS("127.0.0.1", port, f"/devtools/page/{tid}", timeout)
        try: _try(ws.call, "Page.enable", None, min(3, timeout)); self._ws[tid] = (port, ws); return ws.evaluate(expr, timeout)
        except Exception: self._ws.pop(tid, None); ws.close(); raise
    def drain(self):
        em, dead = {}, []
        for tid, (_, ws) in list(self._ws.items()):
            try:
                evs = ws.drain_events()
                if evs: em[tid] = evs
            except Exception: self.drop_ws(tid); dead.append(tid)
        return em, dead
    def sync_paths(self, wanted):
        wanted = set(wanted)
        for p in [k for k in self._vn if k not in wanted]: self._drop_vn(p)
        for p in wanted:
            if p not in self._vn:
                fd = _try(os.open, p, getattr(os, "O_EVTONLY", os.O_RDONLY))
                if fd is not None: self._vn[p], self._fp[fd] = fd, p
    def wait(self, timeout):
        if timeout <= 0: return set(), set()
        sfd = {ws.fileno(): tid for tid, (_, ws) in self._ws.items() if ws.fileno() >= 0}
        ff = select.KQ_NOTE_WRITE | select.KQ_NOTE_EXTEND | select.KQ_NOTE_ATTRIB | select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME
        ch = [select.kevent(s, select.KQ_FILTER_READ, select.KQ_EV_ADD | select.KQ_EV_ONESHOT) for s in sfd] + [select.kevent(f, select.KQ_FILTER_VNODE, select.KQ_EV_ADD | select.KQ_EV_CLEAR | select.KQ_EV_ONESHOT, ff) for f in self._vn.values()]
        if not ch: time.sleep(timeout); return set(), set()
        try: evs = self._kq.control(ch, max(8, len(ch)), timeout)
        except OSError:
            for p in list(self._vn): self._drop_vn(p)
            time.sleep(min(0.2, timeout)); return set(), set()
        ws_r, chg, err = set(), set(), False
        for ev in evs:
            if ev.filter == select.KQ_FILTER_READ and ev.ident in sfd: ws_r.add(sfd[ev.ident])
            elif ev.filter == select.KQ_FILTER_VNODE and ev.ident in self._fp:
                p = self._fp[ev.ident]
                if ev.flags & select.KQ_EV_ERROR: err = True; self._drop_vn(p)
                else:
                    chg.add(p)
                    if ev.fflags & (select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME): self._drop_vn(p)
            elif ev.flags & select.KQ_EV_ERROR: err = True
        if err and not ws_r and not chg: time.sleep(min(0.2, timeout))
        return ws_r, chg
    def clear(self):
        for tid in list(self._ws): self.drop_ws(tid)
        self.sync_paths(())
    def close(self): self.clear(); _try(self._kq.close)


def main():
    for s in (sys.stdout, sys.stderr): _try(s.reconfigure, line_buffering=True)
    ap = argparse.ArgumentParser(description=f"Antigravity 汉化 v{APP_VERSION}")
    for fl, kw in (("--engine", {"default": "observer_plus.js"}), ("--dict", {"default": str(DICT_FILE)}), ("--source-dict", {}), ("--once", {"action": "store_true"}), ("--no-metrics", {"action": "store_true"}), ("--metrics-only", {"action": "store_true"}), ("--uninstall", {"action": "store_true"}), ("--log", {"help": "轮转日志路径"})):
        ap.add_argument(fl, **kw)
    args = ap.parse_args(); pool = _Pool()
    cdp_ok = lambda p: bool(_try(lambda: verify_cdp_version(cdp_http_json(p, "/json/version")), default=False))
    cdp_pages = lambda p: [t for t in (_try(cdp_http_json, p, "/json/list", default=[]) or []) if is_antigravity_page(t)]
    if args.uninstall:
        port = _try(read_port_safe, DEVTOOLS_PORT_FILE)
        n = sum(bool(_try(pool.eval, port, p["id"], "(()=>{try{window.__agy_zh_uninstall?.();}catch{}try{delete window.__agy_zh_injected;delete window.__agy_zh_flag;}catch{window.__agy_zh_injected=false;}return 1;})()", 3)) for p in (cdp_pages(port) if (port and cdp_ok(port)) else ()))
        pool.close(); (print(f" ✓ 已原地卸载 {n} 个运行中页面的注入引擎") if n else None); return 0
    if args.no_metrics and args.metrics_only: print("❌ --no-metrics 与 --metrics-only 不能同时指定"); return 1
    log_p = Path(args.log).expanduser() if args.log else None
    if log_p: log_p.parent.mkdir(parents=True, exist_ok=True)
    def say(msg):
        line = f"[{datetime.now().strftime('%H:%M:%S')}] {msg}" if msg else ""
        _try(print, line)
        if not log_p: return
        try:
            if log_p.exists() and log_p.stat().st_size >= 2 * 1024 * 1024: os.replace(log_p, str(log_p) + ".1")
            fd = os.open(str(log_p), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            try: os.write(fd, (line + "\n").encode("utf-8"))
            finally: os.close(fd)
        except OSError: pass

    eng_p = Path(args.engine) if Path(args.engine).is_absolute() else (SCRIPT_DIR / args.engine)
    dic_p = Path(args.source_dict).expanduser() if (args.source_dict and Path(args.source_dict).expanduser().is_file()) else (Path(args.dict) if Path(args.dict).is_absolute() else (SCRIPT_DIR / args.dict))
    try: bundle = build_injection_bundle(eng_p, dic_p, args.metrics_only, args.no_metrics)
    except Exception as e: say(f"❌ 启动加载失败: {e}"); return 1
    say(f"🚀 Antigravity 汉化 v{APP_VERSION}（词条 {bundle['entries_count']}｜sig={bundle['dict_sig']}）")

    targets, pages, last_port, last_pages_at, last_sleep = {}, [], None, 0.0, 0.0
    last_reload = last_active = last_wall = time.time(); p_probe, p_metrics = None, set()
    def reset_conn(msg=None):
        nonlocal pages, last_pages_at, last_port, p_probe
        if msg: say(msg)
        targets.clear(); pool.clear(); pages, last_pages_at, last_port, p_probe = [], 0.0, None, None
    try:
        while True:
            try:
                now = time.time()
                if now - last_wall > max(20.0, last_sleep + 15.0): pool.clear(); last_pages_at, last_active, p_probe = 0.0, now, None
                last_wall = now
                if now - last_reload >= 3.0:
                    last_reload = now
                    if _st_of(dic_p) != bundle["dict_stamp"] or _st_of(eng_p) != bundle["engine_stamp"]:
                        try: bundle = build_injection_bundle(eng_p, dic_p, args.metrics_only, args.no_metrics); last_active, p_probe = now, None; say(f"♻️  热重载就绪（{bundle['entries_count']} 条，sig={bundle['dict_sig']}）")
                        except Exception as e: say(f"⚠️  热重载失败: {e}")
                port = _try(read_port_safe, DEVTOOLS_PORT_FILE)
                if not port or (port != last_port and not cdp_ok(port)):
                    if not port and last_port is not None: reset_conn("⏸  Antigravity 已关闭，等待重启…")
                    last_sleep = 5.0; time.sleep(5.0); continue
                if port != last_port: reset_conn(f"🔗 连接 Antigravity（127.0.0.1:{port}）"); last_port, last_active = port, now
                if not pages or now - last_pages_at >= (10.0 if now - last_active < 15.0 else 45.0):
                    old = {p["id"] for p in pages}; pages, last_pages_at = cdp_pages(port), now
                    if not pages and not cdp_ok(port): reset_conn("⏸  调试端口已关闭，等待重启…"); last_sleep = 5.0; time.sleep(5.0); continue
                    if p_probe is not None: p_probe.update(p["id"] for p in pages if p["id"] not in old)
                valid, any_act, any_err = set(), False, False
                for t in pages:
                    tid, title = t["id"], (t.get("title") or "未知页面")[:45]; valid.add(tid); st = targets.get(tid); want_push = force_push = False
                    if p_probe is None or tid in p_probe or st is None:
                        r = _try(pool.eval, port, tid, _PROBE_EXPR, 4); info = _try(json.loads, r) if isinstance(r, str) else r
                        if not isinstance(info, dict): any_err = True; continue
                        st = targets.setdefault(tid, {})
                        st["hidden"], st["hud"], st["conv"] = bool(info.get("hidden")), bool(info.get("hasHud")), info.get("convId")
                        any_act = any_act or bool(info.get("working"))
                        same = info.get("version") == bundle["want_ver"] and info.get("dictSig") == bundle["dict_sig"]
                        if info.get("engine") and st.get("doc") == info.get("doc") and same: want_push = not (st["hidden"] and not info.get("working"))
                        else:
                            try:
                                any_act = True
                                if info.get("engine") and not same:
                                    say(f"⬆️  热升级 → {bundle['want_ver']}/{bundle['dict_sig']}: {title}")
                                    pool.eval(port, tid, "(()=>{try{delete window.__agy_zh_injected;}catch{window.__agy_zh_injected=false;}})()", 10)
                                pool.eval(port, tid, bundle["script"], 15); st["doc"], st["hud"] = info.get("doc"), not args.no_metrics; st.pop("sig", None)
                                say(f"{'🔁 重注' if info.get('engine') else '✅ 已注入'}: {title}"); want_push = force_push = True
                            except Exception as e: any_err = True; say(f"⚠️  注入失败 ({tid[:8]}…): {e}"); continue
                    elif tid in p_metrics: want_push = True
                    if want_push and not args.no_metrics and st.get("hud"):
                        try:
                            pl, sig, wk = build_metrics_if_changed(st.get("conv"), None if force_push else st.get("sig"))
                            if pl is not None: pool.eval(port, tid, f"window.__agy_update_metrics?.({pl});", 8); st["sig"] = sig; any_act = True
                            elif wk: any_act = True
                        except Exception: any_err = True
                p_probe = None if any_err else set(); p_metrics.clear()
                if any_err: last_pages_at = 0.0
                for k in [k for k in list(pool._ws) if k not in valid]: pool.drop_ws(k)
                for k in [k for k in targets if k not in valid]: targets.pop(k, None)
                if any_act: last_active = time.time()
                if args.once: return 0
                watches, pend_new = {}, False
                if not args.no_metrics:
                    for tid in valid:
                        st = targets.get(tid) or {}; cid = None if st.get("hidden") else st.get("conv")
                        if cid and _UUID_RE.match(cid):
                            tp = Path(_tp_path(cid.lower()))
                            wp = str(tp) if tp.exists() else next((str(p) for p in tp.parents if p.is_dir() and (p == BRAIN_DIR or BRAIN_DIR in p.parents)), None)
                            if wp: watches.setdefault(wp, set()).add(tid); pend_new = pend_new or (wp != str(tp))
                pool.sync_paths(watches); idle = time.time() - last_active
                last_sleep = 0.8 if any_err else (1.5 if (pend_new and idle < 30.0) else (2.0 if idle < 15.0 else 20.0))
                ws_r, chg = pool.wait(last_sleep)
                if ws_r:
                    em, dead = pool.drain()
                    if dead: last_pages_at = 0.0; (p_probe.update(dead) if p_probe is not None else None)
                    for etid, evs in em.items():
                        for ev in evs:
                            mth = ev.get("method")
                            if mth == "Page.navigatedWithinDocument":
                                m = _ROUTE_RE.search(str((ev.get("params") or {}).get("url") or ""))
                                ncid, st = (m.group(1).lower() if m else None), targets.setdefault(etid, {})
                                if ncid != st.get("conv"): st["conv"] = ncid; p_metrics.add(etid); last_active = time.time()
                            elif mth in ("Page.domContentEventFired", "Page.loadEventFired", "Page.frameNavigated"):
                                if p_probe is not None: p_probe.add(etid)
                                last_active = time.time()
                if chg: p_metrics.update(tid for cp in chg for tid in watches.get(cp, ())); last_active = time.time()
                if not ws_r and not chg: p_probe = None
            except KeyboardInterrupt: say("👋 已停止。"); return 0
            except Exception as e: say(f"⚠️  错误: {e}"); last_sleep = 5.0; time.sleep(5.0)
    finally: pool.close()

if __name__ == "__main__": signal.signal(signal.SIGINT, signal.default_int_handler); sys.exit(main())
