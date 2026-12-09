#!/usr/bin/env python3
"""
Antigravity 汉化 — 后台注入守护进程（run_observer_plus.py）
============================================================
通过本机 127.0.0.1 CDP 调试接口将 observer_plus.js + dict.json 注入
Antigravity 页面，并按需增量推送上下文窗口与 Token 速度遥测数据。

用法:
    python3 run_observer_plus.py                # 前台常驻运行，Ctrl+C 停止
    python3 run_observer_plus.py --once         # 只注入一次后退出
    python3 run_observer_plus.py --no-metrics   # 仅启用界面汉化，关闭小组件数据推送
    python3 run_observer_plus.py --log ~/Library/Logs/agy_zh.log

核心保障:
    · 不修改 Antigravity 任何安装文件
    · 只连 127.0.0.1，零外网访问
    · 持久复用的 CDP WebSocket 连接 + 空闲动态退避轮询
    · 字节偏移增量解析 transcript.jsonl + 有界缓存
"""
import argparse
import calendar
from datetime import datetime
import hashlib
import http.client
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import re
import select
import signal
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.resolve()))
from doctor import MiniWS, DEVTOOLS_PORT_FILE, DICT_FILE, is_antigravity_page  # noqa: E402

SCRIPT_DIR = Path(__file__).parent.resolve()
APP_VERSION = "0.4.3"
POLL_INTERVAL = 6.0
# 事件驱动架构下的兜底心跳间隔：真实写入/路由切换/页面刷新均由 kqueue + CDP Page 事件毫秒级唤醒
ACTIVE_POLL_INTERVAL = 2.0
IDLE_POLL_INTERVAL = 10.0
DEEP_IDLE_POLL_INTERVAL = 20.0
HIDDEN_IDLE_POLL_INTERVAL = 30.0
ACTIVE_PAGES_REFRESH = 10.0
IDLE_PAGES_REFRESH = 25.0
DEEP_PAGES_REFRESH = 45.0
HIDDEN_PAGES_REFRESH = 60.0
BRAIN_DIR = Path.home() / ".gemini" / "antigravity" / "brain"
MAX_CACHE_CONVS = 16
MAX_STEP_END_ENTRIES = 1024
MAX_LOG_BYTES = 2 * 1024 * 1024
KEEP_LOG_BYTES = 512 * 1024

# 模型上下文窗口容量上限（单点维护，同步注入到前端 observer_plus.js）
MODEL_CONTEXT_LIMITS = [
    ["claude", 200000],
    ["opus", 200000],
    ["sonnet", 200000],
    ["haiku", 200000],
    ["flash", 256000],
    ["gpt", 272000],
    ["neon", 512000],
]
DEFAULT_CONTEXT_LIMIT = 1000000
CONTEXT_CAP_PRESETS = [0, 1000000, 512000, 272000, 256000, 200000]

_TRANSCRIPT_CACHE = {}
_STEP_END_TS = {}
_DAY_EPOCH_CACHE = {}
_TRANSCRIPT_PATH_CACHE = {}
_PORT_FILE_STR = str(DEVTOOLS_PORT_FILE)
_PORT_CACHE = {"mtime_ns": None, "size": None, "port": None}
_EMPTY_PAYLOAD_JSON = '{"targetConvId":null,"primary":null,"candidates":[]}'
_ROUTE_URL_RE = re.compile(r"/c/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})", re.I)
_PROBE_EXPR = (
    "(()=>{"
    "var p=String(location.pathname||''),"
    "m=p.match(/\\/c\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i),"
    "s=window.__agy_zh_stats||{};"
    "return JSON.stringify({"
    "engine:window.__agy_zh_injected?(s.engine||'observer'):null,"
    "version:s.version||null,"
    "dictSig:s.dictSig||null,"
    "doc:String(performance.timeOrigin||0),"
    "convId:m?m[1].toLowerCase():null,"
    "hasHud:typeof window.__agy_update_metrics==='function',"
    "hidden:!!document.hidden,"
    "working:!!window.__agy_hud_working"
    "});"
    "})()"
)


# ============================================================
# 持久 CDP WebSocket 连接池与注入工具
# ============================================================

class WSPool:
    """按 target_id 复用本机 CDP WebSocket 连接，自动启用轻量 Page 事件监听，断线自动重连。"""

    def __init__(self):
        self._conns = {}  # target_id -> (port, MiniWS)

    def _drop(self, target_id):
        item = self._conns.pop(target_id, None)
        if item:
            try:
                item[1].close()
            except Exception:
                pass

    def _connect(self, port, target_id, timeout):
        ws = MiniWS("127.0.0.1", port, f"/devtools/page/{target_id}", timeout=timeout)
        try:
            # 仅启用轻量 Page 域事件（监听刷新与 SPA 路由变更，不启用高频 Runtime 控制台事件）
            ws.call("Page.enable", timeout=min(3, timeout))
        except RuntimeError:
            # 宿主不支持 Page.enable 时允许继续复用连接（降级为纯心跳探测）
            pass
        except Exception:
            # 传输层断线或超时可能导致帧流错位，必须关闭连接并上抛，绝不将脏连接放入连接池
            ws.close()
            raise
        self._conns[target_id] = (port, ws)
        return ws

    def evaluate(self, port, target_id, expression, timeout=10):
        item = self._conns.get(target_id)
        if item and item[0] == port:
            ws = item[1]
            try:
                return ws.evaluate(expression, timeout=timeout)
            except Exception:
                self._drop(target_id)
        elif item:
            self._drop(target_id)

        ws = self._connect(port, target_id, timeout=timeout)
        try:
            return ws.evaluate(expression, timeout=timeout)
        except Exception:
            self._drop(target_id)
            raise

    def iter_conns(self):
        return list(self._conns.items())

    def drain_events(self):
        """非阻塞收集所有活跃连接的入站 CDP 事件，返回 (events_by_tid, dead_tids)。"""
        events_by_tid = {}
        dead_tids = []
        for tid, (_, ws) in list(self._conns.items()):
            try:
                evs = ws.drain_events()
                if evs:
                    events_by_tid[tid] = evs
            except Exception:
                self._drop(tid)
                dead_tids.append(tid)
        return events_by_tid, dead_tids

    def retain(self, active_target_ids):
        active = set(active_target_ids)
        for tid in list(self._conns.keys()):
            if tid not in active:
                self._drop(tid)

    def clear(self):
        for tid in list(self._conns.keys()):
            self._drop(tid)


class _CDPHttpClient:
    """持久复用 127.0.0.1 HTTP Keep-Alive 连接，避免频繁创建/销毁本机 TCP 短连接。"""

    def __init__(self):
        self._port = None
        self._conn = None

    def close(self):
        if self._conn is not None:
            try:
                self._conn.close()
            except Exception:
                pass
            self._conn = None
        self._port = None

    def get_json(self, port, path, timeout=3):
        for _ in range(2):
            if self._conn is None or self._port != port:
                self.close()
                self._conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
                self._port = port
            try:
                self._conn.request("GET", path, headers={"Connection": "keep-alive"})
                resp = self._conn.getresponse()
                raw = resp.read()
                if resp.status != 200:
                    self.close()
                    return None
                return json.loads(raw)
            except Exception:
                self.close()
        return None


_WS_POOL = WSPool()
_HTTP_CLIENT = _CDPHttpClient()


def get_port():
    """读取 DevToolsActivePort，带 stat 签名缓存（文件未变动时零 open/read 开销）。"""
    try:
        st = os.stat(_PORT_FILE_STR)
    except OSError:
        _PORT_CACHE["mtime_ns"] = None
        _PORT_CACHE["size"] = None
        _PORT_CACHE["port"] = None
        return None
    if _PORT_CACHE["mtime_ns"] == st.st_mtime_ns and _PORT_CACHE["size"] == st.st_size:
        return _PORT_CACHE["port"]
    try:
        with open(_PORT_FILE_STR, "rb") as f:
            first_line = f.readline().strip()
        port = int(first_line)
    except (ValueError, OSError):
        port = None
    _PORT_CACHE["mtime_ns"] = st.st_mtime_ns
    _PORT_CACHE["size"] = st.st_size
    _PORT_CACHE["port"] = port
    return port


def verify_cdp_server(port):
    """校验本地 127.0.0.1 CDP 端口确实属于 Chromium/Electron/Antigravity 宿主。"""
    info = _HTTP_CLIENT.get_json(port, "/json/version", timeout=3)
    if not isinstance(info, dict):
        return False
    browser = str(info.get("Browser") or "")
    return any(k in browser for k in ("Chrome", "Electron", "Antigravity"))


def get_pages(port):
    data = _HTTP_CLIENT.get_json(port, "/json/list", timeout=3)
    if not isinstance(data, list):
        return []
    return [t for t in data if is_antigravity_page(t)]


def inject(port, target_id, script):
    _WS_POOL.evaluate(port, target_id, script, timeout=15)


def probe(port, target_id):
    """探测页面当前的「文档身份」与引擎状态。

    关键教训：**不能用 target id 判断是否已注入**。
    页面刷新（Cmd+R）后 target id 不变，但注入的脚本已随旧文档消失；
    若仍按 target id 记忆「已注入」，新文档会被永远挡在门外 ——
    这正是「一刷新就变全英文」的根因。
    这里用 performance.timeOrigin 作为文档身份，它每次导航都会变。
    同时回传引擎版本，用于「引擎升级后自动替换」。
    """
    try:
        r = _WS_POOL.evaluate(port, target_id, _PROBE_EXPR, timeout=4)
    except Exception:
        return None
    if isinstance(r, dict):
        return r
    if isinstance(r, str):
        try:
            return json.loads(r)
        except ValueError:
            return None
    return None


def engine_version(script):
    """从注入脚本里读出引擎版本戳（精确锚定常量定义）。"""
    m = re.search(r"ENGINE_VERSION\s*=\s*'([^']+)'", script)
    return m.group(1) if m else None


def force_upgrade(port, target_id):
    """删除页面里的幂等标记，让新引擎热替换接管（无需刷新页面）。"""
    expr = """(() => {
        try { delete window.__agy_zh_injected; } catch (e) { window.__agy_zh_injected = false; }
        return 'ok';
    })()"""
    _WS_POOL.evaluate(port, target_id, expr, timeout=10)


# ============================================================
# 会话日志（transcript.jsonl）解析与实时指标推送
# ============================================================

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


def parse_iso_ts(ts_str):
    """极速解析 ISO8601 时间戳（按日缓存 UTC 纪元秒，比 datetime.fromisoformat 快 10x+；兼容 Python 3.9）。"""
    if not ts_str or not isinstance(ts_str, str):
        return None
    s = ts_str.strip()
    n = len(s)
    # 快路径：标准 UTC 格式 YYYY-MM-DDTHH:MM:SS[.ffffff]Z
    if n >= 20 and s[-1] == "Z" and s[4] == "-" and s[7] == "-" and s[10] == "T" and s[13] == ":" and s[16] == ":":
        day_key = s[:10]
        day_ts = _DAY_EPOCH_CACHE.get(day_key)
        if day_ts is None:
            try:
                day_ts = float(calendar.timegm((int(day_key[0:4]), int(day_key[5:7]), int(day_key[8:10]), 0, 0, 0)))
                if len(_DAY_EPOCH_CACHE) > 256:
                    _DAY_EPOCH_CACHE.clear()
                _DAY_EPOCH_CACHE[day_key] = day_ts
            except ValueError:
                day_ts = None
        if day_ts is not None:
            try:
                return day_ts + int(s[11:13]) * 3600 + int(s[14:16]) * 60 + float(s[17:-1])
            except ValueError:
                pass
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(s).timestamp()
    except ValueError:
        return None


_MODEL_LIMIT_CACHE = {}
_MODEL_NAME_CACHE = {}


def infer_context_limit(model_id):
    """根据模型标识推断 Antigravity 中的活跃上下文窗口上限（Tokens）。"""
    key = model_id or ""
    hit = _MODEL_LIMIT_CACHE.get(key)
    if hit is not None:
        return hit
    m = key.lower()
    res = DEFAULT_CONTEXT_LIMIT
    for k, limit in MODEL_CONTEXT_LIMITS:
        if k in m:
            res = limit
            break
    if len(_MODEL_LIMIT_CACHE) > 128:
        _MODEL_LIMIT_CACHE.clear()
    _MODEL_LIMIT_CACHE[key] = res
    return res


def format_model_name(model_id):
    """将内部模型 ID 格式化为易读名称，如 Gemini 4 Carbon (High)。"""
    if not model_id:
        return "未知模型"
    key = str(model_id)
    hit = _MODEL_NAME_CACHE.get(key)
    if hit is not None:
        return hit
    parts = [p for p in key.split("-") if p]
    if not parts:
        res = key
    else:
        efforts = {"minimal", "low", "medium", "high", "xhigh", "max"}
        suffix = ""
        if len(parts) > 1 and parts[-1].lower() in efforts:
            eff = parts.pop().lower()
            suffix = " (xHigh)" if eff == "xhigh" else f" ({eff.capitalize()})"
        words = [p.upper() if p.lower() in ("gpt", "pro") else p.capitalize() for p in parts]
        res = " ".join(words) + suffix
    if len(_MODEL_NAME_CACHE) > 128:
        _MODEL_NAME_CACHE.clear()
    _MODEL_NAME_CACHE[key] = res
    return res


def _slim_step(rec):
    """提取指标计算所需的最小数值与时间字段，绝不读取或缓存用户聊天正文。"""
    source = rec.get("source")
    slim = {
        "type": rec.get("type"),
        "source": source,
        "ts": parse_iso_ts(rec.get("created_at")),
        "status": rec.get("status"),
    }
    if source == "MODEL" and ("input_tokens" in rec or "output_tokens" in rec):
        slim["is_model"] = True
        if rec.get("model"):
            slim["model"] = rec["model"]
        slim["input_tokens"] = rec.get("input_tokens") or 0
        slim["cache_read_tokens"] = rec.get("cache_read_tokens") or 0
        slim["output_tokens"] = rec.get("output_tokens") or 0
        if "step_index" in rec:
            slim["step_index"] = rec["step_index"]
        if rec.get("tool_calls") or ("tool_calls" in (rec.get("truncated_fields") or ())):
            slim["has_tools"] = True
    return slim


def _prune_transcript_cache():
    if len(_TRANSCRIPT_CACHE) > MAX_CACHE_CONVS:
        ordered = sorted(_TRANSCRIPT_CACHE.items(), key=lambda kv: kv[1].get("accessed", 0.0))
        evict_ids = set(cid for cid, _ in ordered[: len(ordered) - MAX_CACHE_CONVS])
        for cid in evict_ids:
            _TRANSCRIPT_CACHE.pop(cid, None)
            _TRANSCRIPT_PATH_CACHE.pop(cid, None)
        for key in list(_STEP_END_TS.keys()):
            if key[0] in evict_ids:
                _STEP_END_TS.pop(key, None)
    if len(_STEP_END_TS) > MAX_STEP_END_ENTRIES:
        excess = len(_STEP_END_TS) - MAX_STEP_END_ENTRIES
        for key in list(_STEP_END_TS.keys())[:excess]:
            _STEP_END_TS.pop(key, None)


def _new_agg_state():
    """初始化增量状态机聚合快照（仅保留 O(1) 有界字段，绝不常驻全量历史 steps）。"""
    return {
        "model_raw": "",
        "last_ctx": 0,
        "last_in": 0,
        "last_cache": 0,
        "total_out": 0,
        "model_steps": 0,
        "timed_out_sum": 0,
        "timed_dt_sum": 0.0,
        "peak_tps": None,
        "last_tps": None,
        "last_out_tokens": 0,
        "last_duration": None,
        "recent_steps": [],
        "turn_num": 0,
        "step_in_turn": 0,
        "turn_out_sum": 0,
        "turn_steps": 0,
        "turn_timed_out_sum": 0,
        "turn_timed_dt_sum": 0.0,
        "turn_last_tps": None,
        "turn_start_ts": None,
        "turn_end_ts": None,
        "turn_last_ctx": 0,
        "turn_end_ctxs": [],
        "prev_turn_stats": None,
    }


def _copy_agg_state(st):
    cp = dict(st)
    cp["recent_steps"] = list(st["recent_steps"])
    cp["turn_end_ctxs"] = list(st["turn_end_ctxs"])
    return cp


def _advance_agg_state(agg, steps, stop_at, base_idx, conv_id, file_mtime):
    """将 steps[0:stop_at] 增量推进至 agg 状态（lookahead 可安全观察 steps[stop_at:] 边界，与全量遍历 100% 比特等价）。"""
    n_steps = len(steps)
    model_raw = agg["model_raw"]
    last_ctx = agg["last_ctx"]
    last_in = agg["last_in"]
    last_cache = agg["last_cache"]
    total_out = agg["total_out"]
    model_steps = agg["model_steps"]
    timed_out_sum = agg["timed_out_sum"]
    timed_dt_sum = agg["timed_dt_sum"]
    peak_tps = agg["peak_tps"]
    last_tps = agg["last_tps"]
    last_out_tokens = agg["last_out_tokens"]
    last_duration = agg["last_duration"]
    recent_steps = agg["recent_steps"]

    turn_num = agg["turn_num"]
    step_in_turn = agg["step_in_turn"]
    turn_out_sum = agg["turn_out_sum"]
    turn_steps = agg["turn_steps"]
    turn_timed_out_sum = agg["turn_timed_out_sum"]
    turn_timed_dt_sum = agg["turn_timed_dt_sum"]
    turn_last_tps = agg["turn_last_tps"]
    turn_start_ts = agg["turn_start_ts"]
    turn_end_ts = agg["turn_end_ts"]
    turn_last_ctx = agg["turn_last_ctx"]
    turn_end_ctxs = agg["turn_end_ctxs"]
    prev_turn_stats = agg["prev_turn_stats"]

    for idx in range(stop_at):
        step = steps[idx]
        stype = step.get("type")
        source = step.get("source")
        if stype == "USER_INPUT" or source == "USER_EXPLICIT":
            if turn_steps > 0:
                prev_avg = round(turn_timed_out_sum / turn_timed_dt_sum, 1) if turn_timed_dt_sum > 0 else turn_last_tps
                prev_dur = None
                if turn_start_ts is not None and turn_end_ts is not None and 0 <= (turn_end_ts - turn_start_ts) <= 3600:
                    prev_dur = round(turn_end_ts - turn_start_ts, 1)
                elif turn_timed_dt_sum > 0:
                    prev_dur = round(turn_timed_dt_sum, 1)
                prev_turn_stats = {
                    "avgTps": prev_avg,
                    "outTokens": turn_out_sum,
                    "steps": turn_steps,
                    "durationSec": prev_dur,
                }
                if turn_last_ctx > 0:
                    turn_end_ctxs.append(turn_last_ctx)
                    if len(turn_end_ctxs) > 16:
                        del turn_end_ctxs[:-8]
            turn_num += 1
            step_in_turn = 0
            turn_out_sum = 0
            turn_steps = 0
            turn_timed_out_sum = 0
            turn_timed_dt_sum = 0.0
            turn_last_tps = None
            turn_start_ts = step.get("ts")
            turn_end_ts = None
            turn_last_ctx = 0

        if step.get("is_model"):
            model_steps += 1
            step_in_turn += 1
            turn_steps += 1
            if step.get("model"):
                model_raw = step["model"]
            in_tok = int(step.get("input_tokens") or 0)
            cache_tok = int(step.get("cache_read_tokens") or 0)
            out_tok = int(step.get("output_tokens") or 0)
            ctx_tok = in_tok + cache_tok

            last_ctx = ctx_tok
            turn_last_ctx = ctx_tok
            last_in = in_tok
            last_cache = cache_tok
            last_out_tokens = out_tok
            total_out += out_tok
            turn_out_sum += out_tok

            has_tools = bool(step.get("has_tools"))
            step_idx = step.get("step_index", base_idx + idx)
            start_ts = step.get("ts")
            if turn_start_ts is None and start_ts is not None:
                turn_start_ts = start_ts
            end_ts = None

            if idx + 1 < n_steps:
                if has_tools:
                    # 多工具流式派发时，第 1 个工具在模型生成中途就会启动；
                    # 取紧随其后连续 GENERIC（工具派发）记录中最后一条的 created_at，
                    # 更准确地反映模型吐完所有 tool_calls 的时刻，避免出现几千 tok/s 的假尖峰。
                    last_tool_ts = None
                    for k in range(idx + 1, n_steps):
                        nxt = steps[k]
                        ntype = nxt.get("type")
                        nsrc = nxt.get("source")
                        if ntype == "USER_INPUT" or nsrc == "USER_EXPLICIT":
                            break
                        if nxt.get("is_model"):
                            break
                        if ntype == "GENERIC":
                            ts_k = nxt.get("ts")
                            if ts_k is not None:
                                last_tool_ts = ts_k
                        elif last_tool_ts is None:
                            ts_k = nxt.get("ts")
                            if ts_k is not None:
                                last_tool_ts = ts_k
                    end_ts = last_tool_ts
                else:
                    nxt = steps[idx + 1]
                    if nxt.get("type") != "USER_INPUT" and nxt.get("source") != "USER_EXPLICIT":
                        end_ts = nxt.get("ts")
                    else:
                        end_ts = _STEP_END_TS.get((conv_id, step_idx))
            elif step.get("status") == "DONE":
                end_ts = _STEP_END_TS.setdefault((conv_id, step_idx), file_mtime)

            if end_ts is not None:
                turn_end_ts = end_ts
            elif start_ts is not None:
                turn_end_ts = start_ts

            dt = None
            tps = None
            if start_ts is not None and end_ts is not None and out_tok > 0:
                raw_dt = end_ts - start_ts
                if 0 <= raw_dt < 0.5:
                    # 秒级时间戳同秒落盘：小输出可用 0.6s 估算，大输出无法可靠测速则跳过
                    if out_tok <= 150:
                        dt = 0.6
                elif 0.5 <= raw_dt <= 600:
                    dt = raw_dt
                if dt is not None:
                    cand_tps = round(out_tok / dt, 1)
                    # 过滤因并发/时间精度造成的非物理尖峰（>600 tok/s）
                    if cand_tps <= 600:
                        tps = cand_tps
                        timed_out_sum += out_tok
                        timed_dt_sum += dt
                        turn_timed_out_sum += out_tok
                        turn_timed_dt_sum += dt
                        last_tps = tps
                        turn_last_tps = tps
                        last_duration = round(dt, 1)
                        if peak_tps is None or tps > peak_tps:
                            peak_tps = tps

            recent_steps.append({
                "step": step_idx,
                "label": f"第{max(1, turn_num)}轮·{step_in_turn}",
                "kind": "工具" if has_tools else "回复",
                "ctx": ctx_tok,
                "cache": cache_tok,
                "out": out_tok,
                "dt": round(dt, 1) if dt is not None else None,
                "tps": tps,
            })
            if len(recent_steps) > 500:
                del recent_steps[:-500]

    agg["model_raw"] = model_raw
    agg["last_ctx"] = last_ctx
    agg["last_in"] = last_in
    agg["last_cache"] = last_cache
    agg["total_out"] = total_out
    agg["model_steps"] = model_steps
    agg["timed_out_sum"] = timed_out_sum
    agg["timed_dt_sum"] = timed_dt_sum
    agg["peak_tps"] = peak_tps
    agg["last_tps"] = last_tps
    agg["last_out_tokens"] = last_out_tokens
    agg["last_duration"] = last_duration
    agg["turn_num"] = turn_num
    agg["step_in_turn"] = step_in_turn
    agg["turn_out_sum"] = turn_out_sum
    agg["turn_steps"] = turn_steps
    agg["turn_timed_out_sum"] = turn_timed_out_sum
    agg["turn_timed_dt_sum"] = turn_timed_dt_sum
    agg["turn_last_tps"] = turn_last_tps
    agg["turn_start_ts"] = turn_start_ts
    agg["turn_end_ts"] = turn_end_ts
    agg["turn_last_ctx"] = turn_last_ctx
    agg["prev_turn_stats"] = prev_turn_stats


def _finalize_metrics(conv_id, agg, last_rec, mtime_sec):
    model_steps = agg["model_steps"]
    if model_steps == 0:
        return None
    timed_out_sum = agg["timed_out_sum"]
    timed_dt_sum = agg["timed_dt_sum"]
    last_ctx = agg["last_ctx"]
    last_cache = agg["last_cache"]
    last_tps = agg["last_tps"]
    turn_steps = agg["turn_steps"]
    turn_timed_out_sum = agg["turn_timed_out_sum"]
    turn_timed_dt_sum = agg["turn_timed_dt_sum"]
    turn_last_tps = agg["turn_last_tps"]
    turn_start_ts = agg["turn_start_ts"]
    turn_end_ts = agg["turn_end_ts"]
    turn_out_sum = agg["turn_out_sum"]
    turn_last_ctx = agg["turn_last_ctx"]
    turn_end_ctxs = agg["turn_end_ctxs"]
    prev_turn_stats = agg["prev_turn_stats"]

    avg_tps = round(timed_out_sum / timed_dt_sum, 1) if timed_dt_sum > 0 else None
    cache_hit_rate = round(100.0 * last_cache / last_ctx, 1) if last_ctx > 0 else 0.0

    if turn_steps > 0:
        last_turn_avg_tps = round(turn_timed_out_sum / turn_timed_dt_sum, 1) if turn_timed_dt_sum > 0 else (turn_last_tps or last_tps)
        last_turn_out = turn_out_sum
        last_turn_steps = turn_steps
        current_turn_tps = turn_last_tps
        if turn_start_ts is not None and turn_end_ts is not None and 0 <= (turn_end_ts - turn_start_ts) <= 3600:
            last_turn_duration = round(turn_end_ts - turn_start_ts, 1)
        elif turn_timed_dt_sum > 0:
            last_turn_duration = round(turn_timed_dt_sum, 1)
        else:
            last_turn_duration = None
        if turn_last_ctx > 0:
            turn_end_ctxs.append(turn_last_ctx)
    elif prev_turn_stats:
        last_turn_avg_tps = prev_turn_stats["avgTps"]
        last_turn_out = prev_turn_stats["outTokens"]
        last_turn_steps = prev_turn_stats["steps"]
        last_turn_duration = prev_turn_stats.get("durationSec")
        current_turn_tps = None
    else:
        last_turn_avg_tps = avg_tps or last_tps
        last_turn_out = agg["last_out_tokens"]
        last_turn_steps = 1
        last_turn_duration = agg["last_duration"]
        current_turn_tps = None

    avg_ctx_per_turn = None
    if len(turn_end_ctxs) >= 2:
        recent_ctxs = turn_end_ctxs[-6:]
        deltas = [recent_ctxs[i] - recent_ctxs[i - 1] for i in range(1, len(recent_ctxs)) if recent_ctxs[i] > recent_ctxs[i - 1]]
        if deltas:
            avg_ctx_per_turn = int(round(sum(deltas) / len(deltas)))
    elif len(turn_end_ctxs) == 1 and turn_end_ctxs[0] > 0:
        avg_ctx_per_turn = int(turn_end_ctxs[0])

    last_has_tools = bool(last_rec.get("has_tools"))
    is_final_reply = (
        bool(last_rec.get("is_model"))
        and last_rec.get("source") == "MODEL"
        and last_rec.get("status") == "DONE"
        and not last_has_tools
    )
    raw_incomplete = not is_final_reply

    last_turn_e2e_tps = None
    if last_turn_duration and last_turn_duration > 0.5 and last_turn_out > 0:
        cand_e2e = round(last_turn_out / last_turn_duration, 1)
        if cand_e2e <= 600:
            last_turn_e2e_tps = cand_e2e

    model_raw = agg["model_raw"]
    return {
        "convId": conv_id,
        "convShort": conv_id[:8],
        "modelRaw": model_raw,
        "modelName": format_model_name(model_raw),
        "contextLimit": infer_context_limit(model_raw),
        "contextTokens": last_ctx,
        "inputTokens": agg["last_in"],
        "cacheTokens": last_cache,
        "cacheHitRate": cache_hit_rate,
        "lastOutputTokens": agg["last_out_tokens"],
        "lastDurationSec": agg["last_duration"],
        "lastTps": last_tps,
        "avgTps": avg_tps,
        "peakTps": agg["peak_tps"],
        "lastTurnAvgTps": last_turn_avg_tps,
        "lastTurnE2eTps": last_turn_e2e_tps,
        "lastTurnOutputTokens": last_turn_out,
        "lastTurnSteps": last_turn_steps,
        "lastTurnDurationSec": last_turn_duration,
        "avgCtxPerTurn": avg_ctx_per_turn,
        "turnCount": max(1, agg["turn_num"]),
        "currentTurnTps": current_turn_tps,
        "rawIncomplete": raw_incomplete,
        "mtimeSec": mtime_sec,
        "totalOutputTokens": agg["total_out"],
        "modelSteps": model_steps,
        "recentSteps": list(agg["recent_steps"]),
        "updatedAt": int(mtime_sec * 1000),
    }


def _parse_json_line_bytes(line_bytes):
    """直接从 bytes 解析 JSON 行，跳过整行解码与中间大字符串分配；仅遇非法 UTF-8 回退 replace 解码。"""
    if not line_bytes or line_bytes.isspace():
        return None
    try:
        return json.loads(line_bytes)
    except UnicodeDecodeError:
        try:
            return json.loads(line_bytes.decode("utf-8", errors="replace"))
        except ValueError:
            return None
    except ValueError:
        return None


def parse_transcript_metrics(conv_id, transcript_path, st=None):
    """按字节偏移 + O(1) 增量状态机解析 transcript.jsonl，追加新行时不再重算历史记录。"""
    path_str = transcript_path if isinstance(transcript_path, str) else str(transcript_path)
    if st is None:
        try:
            st = os.stat(path_str)
        except OSError:
            return None

    now_ts = time.time()
    cached = _TRANSCRIPT_CACHE.get(conv_id)
    if cached and cached["mtime_ns"] == st.st_mtime_ns and cached["size"] == st.st_size:
        cached["accessed"] = now_ts
        return cached["metrics"]

    # 仅在同 inode 且文件单调增长（防截断覆写落入旧 offset..size 区间）时增量续读；否则全量重读
    if (
        cached
        and cached.get("inode") == st.st_ino
        and st.st_size >= cached.get("size", 0)
        and st.st_size > cached.get("offset", 0)
    ):
        committed = cached["committed"]
        tail = list(cached["tail"])
        tail_base_idx = cached["tail_base_idx"]
        start_offset = cached["offset"]
    else:
        committed = _new_agg_state()
        tail = []
        tail_base_idx = 0
        start_offset = 0

    new_offset = start_offset
    new_steps = []
    try:
        with open(path_str, "rb") as f:
            if start_offset > 0:
                f.seek(start_offset)
            raw = f.read()
        if raw:
            # 仅推进到最后一个完整换行符位置，避免读取写入中的半行 JSON
            last_nl = raw.rfind(b"\n")
            if last_nl != -1:
                new_offset = start_offset + last_nl + 1
                for line_bytes in raw[:last_nl].split(b"\n"):
                    rec = _parse_json_line_bytes(line_bytes)
                    if isinstance(rec, dict):
                        new_steps.append(_slim_step(rec))
    except OSError:
        return None

    combined = tail + new_steps if new_steps else tail
    # 计算可永久定稿（永不再受后续追加行影响）的前缀长度 commit_len
    last_m = -1
    for i in range(len(combined) - 1, -1, -1):
        if combined[i].get("is_model"):
            last_m = i
            break

    commit_len = 0
    if last_m != -1:
        # 若最后一条 model step 之后已有 USER_INPUT，则连该 model step 也已封口定稿
        last_u_after = -1
        for i in range(len(combined) - 1, last_m, -1):
            rec_i = combined[i]
            if rec_i.get("type") == "USER_INPUT" or rec_i.get("source") == "USER_EXPLICIT":
                last_u_after = i
                break
        commit_len = last_u_after if last_u_after != -1 else last_m
    elif len(combined) > 1:
        commit_len = len(combined) - 1

    if commit_len > 0:
        _advance_agg_state(committed, combined, commit_len, tail_base_idx, conv_id, st.st_mtime)
        tail = combined[commit_len:]
        tail_base_idx += commit_len
    else:
        tail = combined

    work_state = _copy_agg_state(committed)
    if tail:
        _advance_agg_state(work_state, tail, len(tail), tail_base_idx, conv_id, st.st_mtime)

    last_rec = tail[-1] if tail else {}
    metrics = _finalize_metrics(conv_id, work_state, last_rec, st.st_mtime)

    _TRANSCRIPT_CACHE[conv_id] = {
        "inode": st.st_ino,
        "offset": new_offset,
        "mtime_ns": st.st_mtime_ns,
        "size": st.st_size,
        "committed": committed,
        "tail": tail,
        "tail_base_idx": tail_base_idx,
        "metrics": metrics,
        "accessed": now_ts,
    }
    _prune_transcript_cache()
    return metrics


def _get_transcript_path_str(norm_target):
    p = _TRANSCRIPT_PATH_CACHE.get(norm_target)
    if p is None:
        if len(_TRANSCRIPT_PATH_CACHE) > 64:
            _TRANSCRIPT_PATH_CACHE.clear()
        p = str(BRAIN_DIR / norm_target / ".system_generated" / "logs" / "transcript.jsonl")
        _TRANSCRIPT_PATH_CACHE[norm_target] = p
    return p


def build_metrics_if_changed(target_conv_id=None, prev_sig=None):
    """按轻量元数据签名短路构建指标载荷：无变化时零 dict 拷贝、零 JSON 序列化、零 SHA256。

    返回 (payload_json_or_None, new_sig, is_working)。
    """
    norm_target = target_conv_id.lower() if (target_conv_id and _UUID_RE.match(target_conv_id)) else None
    if not norm_target:
        sig = (None, 0, 0, False)
        if sig == prev_sig:
            return None, sig, False
        return _EMPTY_PAYLOAD_JSON, sig, False

    tp_str = _get_transcript_path_str(norm_target)
    try:
        st = os.stat(tp_str)
    except OSError:
        sig = (norm_target, 0, 0, False)
        if sig == prev_sig:
            return None, sig, False
        payload = json.dumps({
            "targetConvId": norm_target,
            "primary": None,
            "candidates": [],
        }, ensure_ascii=False, separators=(",", ":"))
        return payload, sig, False

    # 极速短路：若文件 mtime/size 均未变且上次已缓存 metrics，直接计算 is_working 并短路
    m = parse_transcript_metrics(norm_target, tp_str, st=st)
    if not m:
        sig = (norm_target, st.st_mtime_ns, st.st_size, False)
        if sig == prev_sig:
            return None, sig, False
        payload = json.dumps({
            "targetConvId": norm_target,
            "primary": None,
            "candidates": [],
        }, ensure_ascii=False, separators=(",", ":"))
        return payload, sig, False

    # 仅当日志最后一条未完结（如正在调工具或等待模型回复）且 45s 内有更新时，兜底判定为工作中
    is_working = bool(m.get("rawIncomplete") and (time.time() - m.get("mtimeSec", 0)) < 45)
    sig = (norm_target, st.st_mtime_ns, st.st_size, is_working)
    if sig == prev_sig:
        return None, sig, is_working

    m_copy = dict(m)
    m_copy["isWorking"] = is_working
    payload = json.dumps({
        "targetConvId": norm_target,
        "primary": m_copy,
        "candidates": [m_copy],
    }, ensure_ascii=False, separators=(",", ":"))
    return payload, sig, is_working


def build_metrics_payload(target_conv_id=None):
    """兼容接口：精确解析并返回当前路由对应的单个会话指标 JSON。"""
    payload, _, _ = build_metrics_if_changed(target_conv_id, prev_sig=None)
    return payload


def push_metrics(port, target_id, payload_json):
    """通过复用的 CDP WebSocket 将指标推入页面 HUD。"""
    expr = f"if (typeof window.__agy_update_metrics === 'function') window.__agy_update_metrics({payload_json});"
    _WS_POOL.evaluate(port, target_id, expr, timeout=8)


def _file_stamp(p):
    try:
        st = p.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def build_injection_bundle(engine_path, active_dict_path, metrics_only=False, no_metrics=False):
    """构建最终注入 JS 载荷：精准单次替换末尾 (%%DICT%%);，避免注释中的占位符被误替换。"""
    raw_dict = json.loads(active_dict_path.read_text(encoding="utf-8-sig"))
    raw_dict.pop("_meta", None)
    dict_json = json.dumps(raw_dict, ensure_ascii=False, separators=(",", ":"))
    init_zh = "false" if metrics_only else "true"
    init_hud = "false" if no_metrics else "true"
    model_limits_json = json.dumps({
        "rules": MODEL_CONTEXT_LIMITS,
        "defaultLimit": DEFAULT_CONTEXT_LIMIT,
        "presets": CONTEXT_CAP_PRESETS,
    }, ensure_ascii=False, separators=(",", ":"))
    src_text = engine_path.read_text(encoding="utf-8")
    dict_marker = "(%%DICT%%);"
    marker_pos = src_text.rfind(dict_marker)
    if marker_pos == -1:
        raise ValueError(f"{engine_path.name} 缺少末尾 {dict_marker} 占位符")
    sig_seed = (
        f"{dict_json}|zh={init_zh}|hud={init_hud}|limits={model_limits_json}"
        f"|{hashlib.sha256(src_text.encode('utf-8')).hexdigest()[:12]}"
    ).encode("utf-8")
    dict_sig = hashlib.sha256(sig_seed).hexdigest()[:8]
    head = (
        src_text[:marker_pos]
        .replace("%%DICT_SIG%%", dict_sig)
        .replace("%%INIT_ZH%%", init_zh)
        .replace("%%INIT_HUD%%", init_hud)
        .replace("%%MODEL_LIMITS%%", model_limits_json)
    )
    tail = src_text[marker_pos + len(dict_marker):]
    built = f"{head}({dict_json});{tail}"
    return {
        "script": built,
        "entries_count": len(raw_dict),
        "want_ver": engine_version(built),
        "dict_sig": dict_sig,
        "active_dict": active_dict_path,
        "engine_stamp": _file_stamp(engine_path),
        "dict_stamp": _file_stamp(active_dict_path),
    }


def _trim_log_file(path):
    """兼容旧版 stdout 重定向模式：启动时若日志超过 MAX_LOG_BYTES 则截断保留尾部。"""
    try:
        if path.exists() and path.stat().st_size > MAX_LOG_BYTES:
            data = path.read_bytes()[-KEEP_LOG_BYTES:]
            nl = data.find(b"\n")
            if nl != -1:
                data = data[nl + 1:]
            path.write_bytes(data)
    except OSError:
        pass


def _setup_rotating_logger(log_path):
    """配置运行期自动轮转的文件日志器（超过 MAX_LOG_BYTES 自动滚动，保留 1 份旧日志）。"""
    log_path.parent.mkdir(parents=True, exist_ok=True)
    logger = logging.getLogger("antigravity_zh")
    logger.setLevel(logging.INFO)
    logger.propagate = False
    for h in list(logger.handlers):
        logger.removeHandler(h)
        try:
            h.close()
        except Exception:
            pass
    handler = RotatingFileHandler(
        str(log_path),
        maxBytes=MAX_LOG_BYTES,
        backupCount=1,
        encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(handler)
    return logger, handler


class _EventWaiter:
    """基于 macOS kqueue 的零轮询内核事件等待器（监控 CDP WebSocket + transcript.jsonl 写入）。

    空闲期进程完全休眠在内核中（0% CPU、0 轮询唤醒）；一旦页面刷新、SPA 切换对话或
    transcript.jsonl 落盘，内核在微秒级立即唤醒守护进程处理。非 BSD 平台自动降级为 select。
    """

    def __init__(self):
        self._has_kq = hasattr(select, "kqueue")
        self._kq = select.kqueue() if self._has_kq else None
        self._vnode_fds = {}  # path_str -> fd
        self._fd_to_path = {}  # fd -> path_str
        self._o_evtonly = getattr(os, "O_EVTONLY", os.O_RDONLY)

    def _drop_path(self, path_str):
        fd = self._vnode_fds.pop(path_str, None)
        if fd is not None:
            self._fd_to_path.pop(fd, None)
            try:
                os.close(fd)
            except OSError:
                pass

    def sync_paths(self, wanted_paths):
        if not self._kq:
            return
        wanted = set(wanted_paths)
        for old in list(self._vnode_fds.keys()):
            if old not in wanted:
                self._drop_path(old)
        for p in wanted:
            if p in self._vnode_fds:
                continue
            try:
                fd = os.open(p, self._o_evtonly)
                self._vnode_fds[p] = fd
                self._fd_to_path[fd] = p
            except OSError:
                pass

    def wait(self, ws_items, timeout):
        """等待 socket 可读或 vnode 变更，返回 (ws_ready_tids, changed_paths)。"""
        if timeout <= 0:
            return set(), set()

        sock_fd_to_tid = {}
        for tid, (_, ws) in ws_items:
            try:
                sfd = ws.fileno()
                if sfd >= 0:
                    sock_fd_to_tid[sfd] = tid
            except Exception:
                pass

        if self._kq:
            changelist = []
            for sfd in sock_fd_to_tid:
                changelist.append(select.kevent(
                    sfd,
                    filter=select.KQ_FILTER_READ,
                    flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                ))
            vnode_fflags = (
                select.KQ_NOTE_WRITE
                | select.KQ_NOTE_EXTEND
                | select.KQ_NOTE_ATTRIB
                | select.KQ_NOTE_DELETE
                | select.KQ_NOTE_RENAME
            )
            for fd in list(self._vnode_fds.values()):
                changelist.append(select.kevent(
                    fd,
                    filter=select.KQ_FILTER_VNODE,
                    flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR | select.KQ_EV_ONESHOT,
                    fflags=vnode_fflags,
                ))
            if not changelist:
                time.sleep(timeout)
                return set(), set()
            try:
                evs = self._kq.control(changelist, max(8, len(changelist)), timeout)
            except OSError:
                # 若个别 fd 在注册瞬间失效，降级退避一次并清理无效 vnode fd
                for p, fd in list(self._vnode_fds.items()):
                    try:
                        os.fstat(fd)
                    except OSError:
                        self._drop_path(p)
                time.sleep(min(0.2, timeout))
                return set(), set()

            ws_ready = set()
            changed_paths = set()
            saw_error = False
            for ev in evs:
                # 关键修复：BSD/macOS kqueue 在单条 fd 失效时可能不抛异常，而是通过 KQ_EV_ERROR 返回；
                # 必须优先清理失效 fd，绝不能误判为可读/已写入导致 100% CPU 死循环空转。
                if ev.flags & select.KQ_EV_ERROR:
                    saw_error = True
                    if ev.filter == select.KQ_FILTER_VNODE:
                        bad_p = self._fd_to_path.get(ev.ident)
                        if bad_p:
                            self._drop_path(bad_p)
                    elif ev.filter == select.KQ_FILTER_READ:
                        bad_tid = sock_fd_to_tid.get(ev.ident)
                        if bad_tid:
                            ws_ready.add(bad_tid)
                    continue
                if ev.filter == select.KQ_FILTER_READ:
                    tid = sock_fd_to_tid.get(ev.ident)
                    if tid:
                        ws_ready.add(tid)
                elif ev.filter == select.KQ_FILTER_VNODE:
                    p = self._fd_to_path.get(ev.ident)
                    if p:
                        changed_paths.add(p)
                        if ev.fflags & (select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME):
                            self._drop_path(p)
            if saw_error and not ws_ready and not changed_paths:
                time.sleep(min(0.2, timeout))
            return ws_ready, changed_paths

        # 非 kqueue 平台优雅退化为 select
        if not sock_fd_to_tid:
            time.sleep(timeout)
            return set(), set()
        try:
            r, _, _ = select.select(list(sock_fd_to_tid.keys()), [], [], timeout)
            return {sock_fd_to_tid[fd] for fd in r if fd in sock_fd_to_tid}, set()
        except OSError:
            time.sleep(min(0.2, timeout))
            return set(), set()

    def close(self):
        for p in list(self._vnode_fds.keys()):
            self._drop_path(p)
        if self._kq is not None:
            try:
                self._kq.close()
            except OSError:
                pass
            self._kq = None


def _extract_conv_from_url(url):
    if not url:
        return None
    m = _ROUTE_URL_RE.search(str(url))
    return m.group(1).lower() if m else None


# ============================================================

def main():
    # LaunchAgent 把 stdout 重定向到文件时 Python 默认块缓冲（8KB），
    # 会让日志长时间不落盘、看起来像「静默失败」。这里强制行缓冲。
    try:
        sys.stdout.reconfigure(line_buffering=True)
        sys.stderr.reconfigure(line_buffering=True)
    except Exception:
        pass

    ap = argparse.ArgumentParser(description=f"Antigravity 汉化 v{APP_VERSION} · 增强引擎守护进程")
    ap.add_argument("--engine", default="observer_plus.js",
                    help="引擎文件（默认 observer_plus.js）")
    ap.add_argument("--dict", default=str(DICT_FILE), help="词典文件")
    ap.add_argument("--source-dict", default=None, help="可选：额外监听的源词典路径（改动时自动热重载）")
    ap.add_argument("--once", action="store_true", help="只注入一次后退出")
    ap.add_argument("--no-metrics", action="store_true", help="仅启用界面汉化，彻底禁用小组件挂载与本地日志读取")
    ap.add_argument("--metrics-only", action="store_true", help="仅启用上下文/Token 速度小组件，保持原始英文界面")
    ap.add_argument("--log", help="将运行日志写入指定文件（自动按大小轮转）")
    args = ap.parse_args()
    if args.no_metrics and args.metrics_only:
        print("❌ --no-metrics 与 --metrics-only 不能同时指定")
        return 1

    file_logger = None
    file_handler = None
    if args.log:
        log_path = Path(args.log).expanduser()
        file_logger, file_handler = _setup_rotating_logger(log_path)
    else:
        # 兼容旧版直接重定向 stdout 到 translate.log 的部署
        _trim_log_file(SCRIPT_DIR / "translate.log")

    def say(msg):
        line = f"[{datetime.now().strftime('%H:%M:%S')}] {msg}" if msg else ""
        if sys.stdout and not sys.stdout.closed:
            try:
                print(line)
            except OSError:
                pass
        if file_logger:
            file_logger.info(line)

    engine_path = Path(args.engine)
    if not engine_path.is_absolute():
        engine_path = SCRIPT_DIR / engine_path
    dict_path = Path(args.dict)
    if not dict_path.is_absolute():
        dict_path = SCRIPT_DIR / dict_path

    source_dict_path = Path(args.source_dict).expanduser() if args.source_dict else None

    if not engine_path.exists():
        say(f"❌ 引擎文件不存在: {engine_path}")
        return 1
    if not dict_path.exists():
        say(f"❌ 词典文件不存在: {dict_path}")
        return 1

    _src_dict_ok_stamp = [None]

    def resolve_active_dict_path():
        if source_dict_path:
            st = _file_stamp(source_dict_path)
            if st is not None:
                if st == _src_dict_ok_stamp[0]:
                    return source_dict_path
                try:
                    with open(source_dict_path, "rb") as _f:
                        _f.read(1)
                    _src_dict_ok_stamp[0] = st
                    return source_dict_path
                except OSError:
                    _src_dict_ok_stamp[0] = None
        return dict_path

    def load_bundle():
        active_dict = resolve_active_dict_path()
        return build_injection_bundle(
            engine_path,
            active_dict,
            metrics_only=args.metrics_only,
            no_metrics=args.no_metrics,
        )

    try:
        bundle = load_bundle()
    except Exception as e:
        say(f"❌ 加载引擎或词典失败: {e}")
        return 1

    script = bundle["script"]

    mode_label = "仅监测（英文原版）" if args.metrics_only else ("仅汉化（无小组件）" if args.no_metrics else "汉化 + 模型监测")
    say("=" * 56)
    say(f"  Antigravity 汉化 v{APP_VERSION} · 增强引擎守护进程")
    say(f"  运行模式: {mode_label}｜非侵入式 · 纯本地")
    say("=" * 56)
    say(f"📖 词典      : {bundle['active_dict'].name}（{bundle['entries_count']} 条，sig={bundle['dict_sig']}）")
    if source_dict_path and source_dict_path.exists():
        say(f"👀 热重载监听: {source_dict_path}")
    say(f"📄 引擎      : {engine_path.name}（ver={bundle['want_ver'] or '-'}）")
    say(f"🔍 端口文件  : {DEVTOOLS_PORT_FILE}")
    say("按 Ctrl+C 停止")
    say("-" * 56)

    # 记忆「每个 target 的文档身份 + 当前对话路由 + 指标签名」
    doc_ids = {}
    target_conv_ids = {}
    target_has_hud = {}
    target_hidden = {}
    last_metrics_sig = {}
    want_ver = bundle["want_ver"]
    want_dict_sig = bundle["dict_sig"]
    last_port = None
    last_reload_check = time.time()
    last_active_at = time.time()
    last_wall_ts = time.time()
    last_sleep_sec = 0.0
    cached_pages = []
    last_pages_at = 0.0
    force_full_probe = True
    pending_probe_tids = set()
    pending_metrics_tids = set()
    waiter = _EventWaiter()

    def clear_runtime_state():
        doc_ids.clear()
        target_conv_ids.clear()
        target_has_hud.clear()
        target_hidden.clear()
        last_metrics_sig.clear()
        _WS_POOL.clear()
        _HTTP_CLIENT.close()
        waiter.sync_paths(())

    try:
        while True:
            try:
                now_ts = time.time()
                # 检测 Mac 合盖休眠唤醒（墙钟跳跃明显超出本轮计划睡眠时长），主动清理半开连接池并刷新页面列表
                if now_ts - last_wall_ts > max(20.0, last_sleep_sec + 15.0):
                    _WS_POOL.clear()
                    _HTTP_CLIENT.close()
                    last_pages_at = 0.0
                    last_active_at = now_ts
                    force_full_probe = True
                last_wall_ts = now_ts

                if now_ts - last_reload_check >= 3.0:
                    last_reload_check = now_ts
                    cur_dict_path = resolve_active_dict_path()
                    if (
                        cur_dict_path != bundle["active_dict"]
                        or _file_stamp(cur_dict_path) != bundle["dict_stamp"]
                        or _file_stamp(engine_path) != bundle["engine_stamp"]
                    ):
                        try:
                            new_bundle = load_bundle()
                            bundle = new_bundle
                            script = bundle["script"]
                            want_ver = bundle["want_ver"]
                            want_dict_sig = bundle["dict_sig"]
                            last_active_at = now_ts
                            force_full_probe = True
                            say(f"♻️  检测到词典/引擎更新，热重载就绪（{bundle['entries_count']} 条，sig={want_dict_sig}，ver={want_ver}）")
                        except Exception as e:
                            say(f"⚠️  词典/引擎热重载解析失败（保留旧版运行）: {e}")

                port = get_port()
                if not port:
                    if last_port is not None:
                        say("⏸  Antigravity 似乎已关闭，等待重新启动…")
                        say("   提示：2.34 起须用「启动Antigravity（汉化）.command」启动"
                            "（带 --remote-debugging-port），否则不会生成端口文件")
                        clear_runtime_state()
                        cached_pages = []
                        last_pages_at = 0.0
                        last_port = None
                        force_full_probe = True
                    last_sleep_sec = POLL_INTERVAL
                    time.sleep(POLL_INTERVAL)
                    continue

                if port != last_port:
                    if not verify_cdp_server(port):
                        last_sleep_sec = POLL_INTERVAL
                        time.sleep(POLL_INTERVAL)
                        continue
                    say(f"🔗 发现 Antigravity（127.0.0.1:{port}）" if last_port is None
                        else f"🔄 Antigravity 已重启（{last_port} → {port}）")
                    clear_runtime_state()
                    cached_pages = []
                    last_pages_at = 0.0
                    last_port = port
                    last_active_at = now_ts
                    force_full_probe = True

                # 动态节流拉取 /json/list（通过 Keep-Alive 复用 TCP 连接）
                idle_elapsed = now_ts - last_active_at
                if idle_elapsed < 12.0:
                    pages_interval = ACTIVE_PAGES_REFRESH
                elif idle_elapsed < 40.0:
                    pages_interval = IDLE_PAGES_REFRESH
                elif idle_elapsed < 180.0:
                    pages_interval = DEEP_PAGES_REFRESH
                else:
                    pages_interval = HIDDEN_PAGES_REFRESH

                if not cached_pages or (now_ts - last_pages_at) >= pages_interval:
                    old_tids = {p["id"] for p in cached_pages}
                    cached_pages = get_pages(port)
                    last_pages_at = now_ts
                    if not cached_pages and not verify_cdp_server(port):
                        say("⏸  Antigravity 调试端口已关闭，等待重新启动…")
                        clear_runtime_state()
                        cached_pages = []
                        last_pages_at = 0.0
                        last_port = None
                        force_full_probe = True
                        last_sleep_sec = POLL_INTERVAL
                        time.sleep(POLL_INTERVAL)
                        continue
                    for p in cached_pages:
                        if p["id"] not in old_tids:
                            pending_probe_tids.add(p["id"])

                valid_tids = []
                any_activity = False
                any_probe_failed = False
                all_hidden = True
                for t in cached_pages:
                    tid = t["id"]
                    valid_tids.append(tid)
                    title = (t.get("title") or "未知页面")[:47]

                    need_probe = force_full_probe or (tid in pending_probe_tids) or (tid not in doc_ids)
                    if not need_probe:
                        # 极速免 probe 路径：仅处理 kqueue 通知的 transcript 写入或 SPA 路由变更，0 次页面 JS 探测
                        if not target_hidden.get(tid):
                            all_hidden = False
                        if (tid in pending_metrics_tids) and (not args.no_metrics) and target_has_hud.get(tid):
                            try:
                                prev_sig = last_metrics_sig.get(tid)
                                payload_json, new_sig, is_working = build_metrics_if_changed(target_conv_ids.get(tid), prev_sig)
                                if is_working:
                                    any_activity = True
                                if payload_json is not None:
                                    push_metrics(port, tid, payload_json)
                                    last_metrics_sig[tid] = new_sig
                                    any_activity = True
                            except Exception:
                                any_probe_failed = True
                                pending_probe_tids.add(tid)
                        continue

                    info = probe(port, tid)
                    if info is None:
                        any_probe_failed = True
                        all_hidden = False
                        continue                      # 页面瞬时不响应，下轮强制刷新列表重试
                    target_hidden[tid] = bool(info.get("hidden"))
                    target_has_hud[tid] = bool(info.get("hasHud"))
                    target_conv_ids[tid] = info.get("convId")
                    if not info.get("hidden"):
                        all_hidden = False
                    if info.get("working"):
                        any_activity = True
                    doc = info.get("doc")
                    cur_ver = info.get("version")
                    cur_dict_sig = info.get("dictSig")
                    same_bundle = (cur_ver == want_ver) and (cur_dict_sig == want_dict_sig)

                    # 同一文档 + 引擎在跑 + 版本与词典签名一致 → 仅按需增量推送上下文与速度指标
                    if info.get("engine") and doc_ids.get(tid) == doc and same_bundle:
                        if not args.no_metrics and info.get("hasHud"):
                            # 页面最小化/隐藏且未运行中时跳过磁盘 stat 与指标推送，进一步降功耗
                            if info.get("hidden") and not info.get("working"):
                                continue
                            try:
                                prev_sig = last_metrics_sig.get(tid)
                                payload_json, new_sig, is_working = build_metrics_if_changed(info.get("convId"), prev_sig)
                                if is_working:
                                    any_activity = True
                                if payload_json is not None:
                                    push_metrics(port, tid, payload_json)
                                    last_metrics_sig[tid] = new_sig
                                    any_activity = True
                            except Exception:
                                any_probe_failed = True
                        continue

                    try:
                        any_activity = True
                        if info.get("engine") and not same_bundle:
                            # 引擎版本或词典签名变化 → 清幂等标记后热替换（无需刷新页面）
                            say(f"⬆️  热升级 {cur_ver or '(旧版)'}/{cur_dict_sig or '-'} → {want_ver}/{want_dict_sig}: {title}")
                            force_upgrade(port, tid)
                        inject(port, tid, script)
                        doc_ids[tid] = doc
                        target_has_hud[tid] = not args.no_metrics
                        last_metrics_sig.pop(tid, None)
                        if info.get("engine"):
                            say(f"🔁 文档已刷新/热重载，重新注入: {title}")
                        else:
                            say(f"✅ 已注入增强汉化: {title}")
                        if not args.no_metrics:
                            try:
                                payload_json, new_sig, _ = build_metrics_if_changed(info.get("convId"), None)
                                if payload_json is not None:
                                    push_metrics(port, tid, payload_json)
                                    last_metrics_sig[tid] = new_sig
                            except Exception:
                                pass
                    except Exception as e:
                        any_probe_failed = True
                        say(f"⚠️  注入失败 ({tid[:8]}…): {e}")

                force_full_probe = False
                pending_probe_tids.clear()
                pending_metrics_tids.clear()

                if any_probe_failed:
                    last_pages_at = 0.0
                    force_full_probe = True
                active_set = set(valid_tids)
                _WS_POOL.retain(active_set)
                for stale_tid in list(doc_ids.keys()):
                    if stale_tid not in active_set:
                        doc_ids.pop(stale_tid, None)
                        target_conv_ids.pop(stale_tid, None)
                        target_has_hud.pop(stale_tid, None)
                        target_hidden.pop(stale_tid, None)
                        last_metrics_sig.pop(stale_tid, None)
                if any_activity:
                    last_active_at = time.time()

                if args.once:
                    say("--once 指定：注入完成，退出。")
                    return 0

                # 同步 kqueue 监听集合：当前活跃对话的 transcript.jsonl（尚未创建时逐级向上退守最近的已存在目录）
                watch_paths = {}  # path_str -> set(tid)
                has_pending_new_conv = False
                if not args.no_metrics:
                    for tid in valid_tids:
                        if target_hidden.get(tid):
                            continue
                        cid = target_conv_ids.get(tid)
                        if cid and _UUID_RE.match(cid):
                            tp_str = _get_transcript_path_str(cid.lower())
                            if os.path.exists(tp_str):
                                watch_paths.setdefault(tp_str, set()).add(tid)
                            else:
                                has_pending_new_conv = True
                                # 逐级向上找到最近的已存在父目录（logs -> .system_generated -> <conv_id> -> brain）
                                cur_dir = os.path.dirname(tp_str)
                                brain_str = str(BRAIN_DIR)
                                for _ in range(4):
                                    if os.path.isdir(cur_dir):
                                        watch_paths.setdefault(cur_dir, set()).add(tid)
                                        break
                                    if cur_dir == brain_str:
                                        break
                                    parent_dir = os.path.dirname(cur_dir)
                                    if parent_dir == cur_dir:
                                        break
                                    cur_dir = parent_dir
                waiter.sync_paths(watch_paths.keys())

                idle_for = time.time() - last_active_at
                if any_probe_failed:
                    sleep_sec = 0.8
                elif idle_for < 12.0:
                    sleep_sec = ACTIVE_POLL_INTERVAL
                elif all_hidden and cached_pages:
                    sleep_sec = HIDDEN_IDLE_POLL_INTERVAL
                elif idle_for < 40.0:
                    sleep_sec = IDLE_POLL_INTERVAL
                elif idle_for < 180.0:
                    sleep_sec = DEEP_IDLE_POLL_INTERVAL
                else:
                    sleep_sec = HIDDEN_IDLE_POLL_INTERVAL
                if has_pending_new_conv and idle_for < 30.0:
                    sleep_sec = min(sleep_sec, 1.5)

                last_sleep_sec = sleep_sec
                ws_ready, changed_paths = waiter.wait(_WS_POOL.iter_conns(), sleep_sec)

                # 消费 CDP 入站事件（Page 刷新 / SPA 切换路由 / 连接断开）
                if ws_ready:
                    events_by_tid, dead_tids = _WS_POOL.drain_events()
                    for dtid in dead_tids:
                        pending_probe_tids.add(dtid)
                        last_pages_at = 0.0
                    for etid, evs in events_by_tid.items():
                        for ev in evs:
                            method = ev.get("method")
                            if method == "Page.navigatedWithinDocument":
                                new_cid = _extract_conv_from_url((ev.get("params") or {}).get("url"))
                                if new_cid != target_conv_ids.get(etid):
                                    target_conv_ids[etid] = new_cid
                                    pending_metrics_tids.add(etid)
                                    last_active_at = time.time()
                            elif method in ("Page.domContentEventFired", "Page.loadEventFired", "Page.frameNavigated"):
                                pending_probe_tids.add(etid)
                                last_active_at = time.time()

                # 消费 transcript.jsonl 文件写入事件（免 probe 极速增量推送）
                if changed_paths:
                    for cp in changed_paths:
                        for mtid in watch_paths.get(cp, ()):
                            pending_metrics_tids.add(mtid)
                    last_active_at = time.time()

                # 若本次为定时心跳超时唤醒（无事件），执行一次低频全量保活探测
                if not ws_ready and not changed_paths:
                    force_full_probe = True

            except KeyboardInterrupt:
                say("")
                say("👋 已停止。提示：页面内已注入的脚本会继续运行，")
                say("   如需恢复英文，可在小组件弹窗点击「中」原地切换，或按 Cmd+R 刷新页面。")
                return 0
            except Exception as e:
                say(f"⚠️  错误: {e}")
                last_sleep_sec = POLL_INTERVAL
                time.sleep(POLL_INTERVAL)
    finally:
        waiter.close()
        _WS_POOL.clear()
        _HTTP_CLIENT.close()
        if file_handler:
            try:
                file_handler.close()
            except Exception:
                pass


if __name__ == "__main__":
    signal.signal(signal.SIGINT, signal.default_int_handler)
    sys.exit(main())
