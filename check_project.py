#!/usr/bin/env python3
"""
Antigravity 汉化 — 项目质量自检脚本（纯标准库，零外部依赖）
==========================================================
在修改 dict.json / observer_plus.js / run_observer_plus.py 后执行：
    python3 check_project.py
"""
import json
import py_compile
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).parent.resolve()
ERRORS = []
WARNINGS = []


def fail(msg):
    ERRORS.append(msg)
    print(f"❌ {msg}")


def warn(msg):
    WARNINGS.append(msg)
    print(f"⚠️  {msg}")


def ok(msg):
    print(f"✅ {msg}")


def check_dict():
    p = ROOT / "dict.json"
    try:
        data = json.loads(p.read_text(encoding="utf-8-sig"))
    except Exception as e:
        fail(f"dict.json 解析失败: {e}")
        return

    entries = {k: v for k, v in data.items() if not k.startswith("_")}
    if len(entries) < 1000:
        fail(f"dict.json 词条数异常偏少: {len(entries)}")
    else:
        ok(f"dict.json JSON 合法，有效词条 {len(entries)} 条")

    # 1. 键/值合法性
    bad = [k for k, v in entries.items()
           if not isinstance(v, str) or not v.strip() or k != k.strip() or len(k) < 2 or not re.search(r"[A-Za-z]", k)]
    if bad:
        fail(f"存在 {len(bad)} 条无效词条: {bad[:5]}")

    # 2. 大小写译文冲突检查
    lower_map = {}
    for k, v in entries.items():
        lower_map.setdefault(k.lower(), []).append((k, v))
    conflicts = {kl: vs for kl, vs in lower_map.items() if len(set(v for _, v in vs)) > 1}
    if conflicts:
        fail(f"存在 {len(conflicts)} 组大小写译文冲突: {list(conflicts.items())[:5]}")
    else:
        ok("dict.json 无大小写译文冲突")

    # 3. 确认思考档位保持英文
    efforts = [k for k in ("Minimal", "Low", "Medium", "High", "xHigh", "Extra High", "Extra", "Max") if k in entries]
    if efforts:
        warn(f"以下思考档位在 dict.json 中被翻译（按约定应保持英文）: {efforts}")

    # 3.5 检查可被 dictLower 自动覆盖的冗余大小写重复键
    redundant_case = []
    for kl, vs in lower_map.items():
        if len(vs) > 1 and len(set(v for _, v in vs)) == 1:
            eligible = [
                k for k, _ in vs
                if (" " in k) or (len(k) >= 4 and not re.match(r"^[a-z0-9_-]+$", k))
            ]
            if len(eligible) > 1:
                redundant_case.append(eligible)
    if redundant_case:
        warn(f"dict.json 含 {len(redundant_case)} 组可被 dictLower 覆盖的冗余大小写键: {redundant_case[:5]}")

    # 4. 检查冗余 HTML 实体键
    html_entities = [k for k in entries if re.search(r"&(?:amp|lt|gt|quot|nbsp);", k)]
    if html_entities:
        warn(f"dict.json 含 {len(html_entities)} 条 HTML 实体键（DOM textContent 已解码，通常冗余）: {html_entities[:5]}")


def check_js():
    p = ROOT / "observer_plus.js"
    src = p.read_text(encoding="utf-8")
    for token in ("%%DICT%%", "%%DICT_SIG%%", "%%INIT_ZH%%", "%%INIT_HUD%%", "%%MODEL_LIMITS%%", "ENGINE_VERSION"):
        if token not in src:
            fail(f"observer_plus.js 缺少关键标记: {token}")
    dict_occurrences = src.count("%%DICT%%")
    if dict_occurrences != 1:
        fail(f"observer_plus.js 中 %%DICT%% 应仅在尾部出现 1 次，实际出现 {dict_occurrences} 次（会重复注入整份词典）")
    else:
        ok("observer_plus.js 中 %%DICT%% 仅出现 1 次（无重复注入风险）")

    m = re.search(r"ENGINE_VERSION\s*=\s*'([^']+)'", src)
    if not m:
        fail("observer_plus.js 无法提取 ENGINE_VERSION")
    else:
        eng_ver = m.group(1)
        ok(f"observer_plus.js 标记完整（ENGINE_VERSION={eng_ver}）")
        rop_src = (ROOT / "run_observer_plus.py").read_text(encoding="utf-8")
        m_app = re.search(r'APP_VERSION\s*=\s*"([^"]+)"', rop_src)
        if m_app and m_app.group(1) != eng_ver:
            fail(f"版本号不一致：run_observer_plus.py={m_app.group(1)} vs observer_plus.js={eng_ver}")
        elif m_app:
            ok(f"版本号一致（v{eng_ver}）")
        readme_p = ROOT / "README.md"
        if readme_p.exists():
            first_line = readme_p.read_text(encoding="utf-8").splitlines()[0]
            m_rd = re.search(r"v(\d+\.\d+\.\d+)", first_line)
            if not m_rd:
                warn("README.md 标题未提取到版本号")
            elif m_rd.group(1) != eng_ver:
                fail(f"README.md 标题版本号不一致：README.md=v{m_rd.group(1)} vs observer_plus.js=v{eng_ver}")
            else:
                ok(f"README.md 标题版本号一致（v{eng_ver}）")

        for sh_name in ("deploy_to_launchagent.sh", "uninstall.sh"):
            sh_p = ROOT / sh_name
            if not sh_p.exists():
                continue
            head = "\n".join(sh_p.read_text(encoding="utf-8").splitlines()[:5])
            m_sh = re.search(r"v(\d+\.\d+\.\d+)", head)
            if not m_sh:
                warn(f"{sh_name} 头部未提取到版本号")
            elif m_sh.group(1) != eng_ver:
                fail(f"{sh_name} 头部版本号不一致：{sh_name}=v{m_sh.group(1)} vs observer_plus.js=v{eng_ver}")
            else:
                ok(f"{sh_name} 头部版本号一致（v{eng_ver}）")

    if not src.strip().endswith("(%%DICT%%);"):
        fail("observer_plus.js 结尾不符合 IIFE 契约 '(%%DICT%%);'")

    if r"[\s$]" in src:
        fail("observer_plus.js 存在错误的正则字符类 '[\\s$]'（应使用 '(?:\\s|$)'）")
    else:
        ok("observer_plus.js 动态正则边界写法校验通过")

    if not (ROOT / "uninstall.sh").exists():
        fail("缺少 uninstall.sh 卸载脚本")
    else:
        ok("uninstall.sh 就绪")


def check_shell_scripts():
    scripts = sorted(list(ROOT.glob("*.sh")) + list(ROOT.glob("*.command")))
    if not scripts:
        warn("未找到任何 .sh / .command 脚本")
        return
    bash_bin = shutil.which("bash") or "/bin/bash"
    for sp in scripts:
        r = subprocess.run([bash_bin, "-n", str(sp)], capture_output=True, text=True)
        if r.returncode != 0:
            fail(f"{sp.name} Bash 语法错误: {(r.stderr or r.stdout).strip()}")
        else:
            ok(f"{sp.name} Bash 语法检查通过")


def check_bundle_and_js_syntax():
    sys.path.insert(0, str(ROOT))
    import run_observer_plus as rop

    engine_path = ROOT / "observer_plus.js"
    dict_path = ROOT / "dict.json"
    bundle = rop.build_injection_bundle(engine_path, dict_path)
    built = bundle["script"]
    for tok in ("%%DICT%%", "%%DICT_SIG%%", "%%INIT_ZH%%", "%%INIT_HUD%%", "%%MODEL_LIMITS%%"):
        if tok in built:
            fail(f"打包后的注入脚本仍残留未替换占位符: {tok}")
            return

    # 回归验证：即使词典含 */ 字符，也绝不会破坏顶部注释或导致 JS 语法错误
    with tempfile.TemporaryDirectory() as td:
        tmp_dict = Path(td) / "dict.json"
        tmp_dict.write_text(json.dumps({"Test */ glob": "测试 */ 通配符"}, ensure_ascii=False), encoding="utf-8")
        safe_bundle = rop.build_injection_bundle(engine_path, tmp_dict)
        if safe_bundle["script"].count("测试 */ 通配符") != 1:
            fail("词典打包校验失败：测试词条注入次数异常")
            return

        tmp_js = Path(td) / "bundle.js"
        tmp_js.write_text(built, encoding="utf-8")
        tmp_safe_js = Path(td) / "safe_bundle.js"
        tmp_safe_js.write_text(safe_bundle["script"], encoding="utf-8")

        node_bin = shutil.which("node")
        jsc_bin = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
        if node_bin:
            for label, fp in (("完整注入包", tmp_js), ("含 */ 词典回归包", tmp_safe_js)):
                r = subprocess.run([node_bin, "--check", str(fp)], capture_output=True, text=True)
                if r.returncode != 0:
                    fail(f"{label} JS 语法错误（node --check）: {(r.stderr or r.stdout).strip()}")
                    return
            ok(f"JS 注入包语法校验通过（node --check，体积 {len(built.encode('utf-8')) // 1024} KB）")
        elif Path(jsc_bin).exists():
            for label, fp in (("完整注入包", tmp_js), ("含 */ 词典回归包", tmp_safe_js)):
                r = subprocess.run(
                    [jsc_bin, "-e", "checkSyntax(arguments[0]);", "--", str(fp)],
                    capture_output=True,
                    text=True,
                )
                if r.returncode != 0:
                    fail(f"{label} JS 语法错误（jsc）: {(r.stderr or r.stdout).strip()}")
                    return
            ok(f"JS 注入包语法校验通过（jsc，体积 {len(built.encode('utf-8')) // 1024} KB）")
        else:
            warn("未找到 node 或 jsc，跳过 JS 语法解析检查")


def check_python():
    for name in ("doctor.py", "run_observer_plus.py", "check_project.py"):
        try:
            py_compile.compile(str(ROOT / name), doraise=True)
            ok(f"{name} 语法编译通过")
        except py_compile.PyCompileError as e:
            fail(f"{name} 语法错误: {e}")


def check_incremental_parser():
    import os
    sys.path.insert(0, str(ROOT))
    import doctor
    import run_observer_plus as rop

    assert rop.is_antigravity_page is doctor.is_antigravity_page, "is_antigravity_page 应由 doctor.py 单点提供"
    assert rop.format_model_name("claude-opus-5-5-max") == "Claude Opus 5 5 (Max)"
    assert rop.format_model_name("gemini-4-neon-minimal") == "Gemini 4 Neon (Minimal)"
    assert rop.format_model_name("gemini-4-neon-xhigh") == "Gemini 4 Neon (xHigh)"
    assert rop.infer_context_limit("Opus 4.5") == 200000
    assert rop.infer_context_limit("Sonnet 4.5") == 200000
    assert rop.infer_context_limit("Haiku 4.5") == 200000
    assert rop.infer_context_limit("gemini-4-neon-high") == 512000

    cid = "11111111-2222-3333-4444-555555555555"
    rop._TRANSCRIPT_CACHE.pop(cid, None)
    with tempfile.TemporaryDirectory() as td:
        tp = Path(td) / "transcript.jsonl"
        line1 = json.dumps({
            "type": "USER_INPUT",
            "source": "USER_EXPLICIT",
            "created_at": "2026-11-27T10:00:00Z",
            "content": "<USER_REQUEST>hello</USER_REQUEST>",
        }) + "\n"
        line2 = json.dumps({
            "source": "MODEL",
            "model": "gemini-4-neon-medium",
            "input_tokens": 1000,
            "cache_read_tokens": 4000,
            "output_tokens": 200,
            "created_at": "2026-11-27T10:00:01Z",
            "status": "DONE",
            "step_index": 1,
        }) + "\n"
        tp.write_text(line1 + line2, encoding="utf-8")
        m1 = rop.parse_transcript_metrics(cid, tp)
        assert m1 and m1["contextTokens"] == 5000 and m1["totalOutputTokens"] == 200, f"m1 异常: {m1}"

        # 回归验证：同字节数原位覆写（仅 mtime_ns 变化）也必须重新解析，不得沿用旧缓存
        line2_same_len = line2.replace("4000", "4500")
        assert len(line2_same_len) == len(line2)
        old_st = tp.stat()
        tp.write_text(line1 + line2_same_len, encoding="utf-8")
        os.utime(tp, ns=(old_st.st_atime_ns, old_st.st_mtime_ns + 1_000_000))
        m1_ov = rop.parse_transcript_metrics(cid, tp)
        assert m1_ov and m1_ov["contextTokens"] == 5500, f"同字节覆写未重读: {m1_ov}"

        # 恢复为 line1 + line2 并追加第 2 轮（含半行测试）
        tp.write_text(line1 + line2, encoding="utf-8")
        os.utime(tp, ns=(old_st.st_atime_ns, old_st.st_mtime_ns + 2_000_000))
        _ = rop.parse_transcript_metrics(cid, tp)
        line3 = json.dumps({
            "source": "MODEL",
            "model": "gemini-4-neon-medium",
            "input_tokens": 500,
            "cache_read_tokens": 5200,
            "output_tokens": 300,
            "created_at": "2026-11-27T10:00:04Z",
            "status": "DONE",
            "step_index": 2,
        }) + "\n"
        with open(tp, "a", encoding="utf-8") as f:
            f.write(line3 + '{"partial": ')
        m2 = rop.parse_transcript_metrics(cid, tp)
        assert m2 and m2["contextTokens"] == 5700 and m2["totalOutputTokens"] == 500 and m2["modelSteps"] == 2, f"m2 异常: {m2}"
        assert m2["rawIncomplete"] is False, f"最终模型回复不应标记为 rawIncomplete: {m2}"

        # 回归验证：工具执行结果（GENERIC, source=MODEL, status=DONE 但无 token）不应误判为本轮已完结
        line4 = json.dumps({
            "type": "GENERIC",
            "source": "MODEL",
            "created_at": "2026-11-27T10:00:05Z",
            "status": "DONE",
        }) + "\n"
        tp.write_text(line1 + line2 + line3 + line4, encoding="utf-8")
        m3 = rop.parse_transcript_metrics(cid, tp)
        assert m3 and m3["rawIncomplete"] is True, f"GENERIC 工具返回不应误判为最终回复: {m3}"

        # 回归验证：上次有半行时，文件被截断覆写落入 (offset, old_size) 区间必须全量重读，不得错位续读
        tp.write_text(line1 + line2 + '{"partial_very_long_tail_padding_1234567890": ', encoding="utf-8")
        old_st2 = tp.stat()
        os.utime(tp, ns=(old_st2.st_atime_ns, old_st2.st_mtime_ns + 3_000_000))
        _ = rop.parse_transcript_metrics(cid, tp)
        shorter_overwrite = line1 + line2.replace("4000", "4600") + '{"p":1'
        assert len(shorter_overwrite) < len(line1 + line2 + '{"partial_very_long_tail_padding_1234567890": ')
        tp.write_text(shorter_overwrite, encoding="utf-8")
        os.utime(tp, ns=(old_st2.st_atime_ns, old_st2.st_mtime_ns + 4_000_000))
        m_trunc = rop.parse_transcript_metrics(cid, tp)
        assert m_trunc and m_trunc["contextTokens"] == 5600, f"半行截断覆写未触发全量重读: {m_trunc}"

        # 回归验证：UTF-8 BOM 词典解析兼容
        bom_dict = Path(td) / "bom_dict.json"
        bom_dict.write_bytes(b"\xef\xbb\xbf" + json.dumps({"Settings": "设置"}, ensure_ascii=False).encode("utf-8"))
        bom_bundle = rop.build_injection_bundle(ROOT / "observer_plus.js", bom_dict)
        assert bom_bundle["entries_count"] == 1, f"UTF-8 BOM 词典解析失败: {bom_bundle}"

        # 回归验证：轻量签名短路（无变化时不重复序列化 JSON）
        p0, s0, _ = rop.build_metrics_if_changed(None, None)
        assert p0 is not None
        p1, s1, _ = rop.build_metrics_if_changed(None, s0)
        assert p1 is None and s1 == s0
    rop._TRANSCRIPT_CACHE.pop(cid, None)
    assert rop.is_antigravity_page({"type": "page", "url": "http://127.0.0.1:12345/c/abc"})
    assert rop.is_antigravity_page({"type": "page", "url": "http://[::1]:12345/c/abc"})
    assert not rop.is_antigravity_page({"type": "page", "url": "devtools://devtools/bundled/inspector.html"})
    assert not rop.is_antigravity_page({"type": "page", "url": "about:blank"})

    # 校验危险脚本的参数防呆
    bash_bin = shutil.which("bash") or "/bin/bash"
    ru = subprocess.run([bash_bin, str(ROOT / "uninstall.sh"), "--keep-dic"], capture_output=True, encoding="utf-8", errors="replace")
    assert ru.returncode != 0 and "未知参数" in (ru.stdout + ru.stderr), f"uninstall.sh 应拒绝未知参数防止误删: rc={ru.returncode} out={ru.stdout!r} err={ru.stderr!r}"
    rd = subprocess.run([bash_bin, str(ROOT / "deploy_to_launchagent.sh"), "--no-metrics", "--metrics-only"], capture_output=True, encoding="utf-8", errors="replace")
    assert rd.returncode != 0 and "不能同时指定" in (rd.stdout + rd.stderr), f"deploy_to_launchagent.sh 应拒绝互斥参数: rc={rd.returncode} out={rd.stdout!r} err={rd.stderr!r}"

    # 回归验证：前端引擎边界行为（拆句数字更新、属性移除不复活、纯小写拆句保护、多页签隐藏按钮切换）
    node_bin = shutil.which("node")
    jsc_bin = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
    js_runner = node_bin or (jsc_bin if Path(jsc_bin).exists() else None)
    if js_runner:
        bundle_full = rop.build_injection_bundle(ROOT / "observer_plus.js", ROOT / "dict.json")
        js_reg = r"""
var window = globalThis; window.window = window;
window.location = { pathname: '/c/11111111-2222-3333-4444-555555555555' };
window.performance = { timeOrigin: 1 };
window.localStorage = { getItem: function(){return null;}, setItem: function(){} };
var console = { log: function(){}, warn: function(){} }; window.console = console;
var NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
window.NodeFilter = NodeFilter;
function N(t, tag, txt) {
  this.nodeType = t; this.tagName = tag || ''; this.id = ''; this.className = '';
  this.isContentEditable = false; this.isConnected = true; this._vis = true;
  this.parentNode = null; this.parentElement = null;
  this.childNodes = []; this.children = []; this.firstChild = null; this.nextSibling = null;
  this._attrs = Object.create(null); this._text = txt || '';
}
Object.defineProperty(N.prototype, 'nodeValue', {
  get: function(){ return this.nodeType === 3 ? this._text : null; },
  set: function(v){ if (this.nodeType === 3) this._text = String(v); }
});
Object.defineProperty(N.prototype, 'textContent', {
  get: function(){ return this.nodeType === 3 ? this._text : this.childNodes.map(function(c){return c.textContent;}).join(''); },
  set: function(v){ this._text = String(v); }
});
N.prototype.appendChild = function(c) {
  c.parentNode = this; c.parentElement = this.nodeType === 1 ? this : null;
  if (this.childNodes.length) this.childNodes[this.childNodes.length - 1].nextSibling = c;
  else this.firstChild = c;
  this.childNodes.push(c); if (c.nodeType === 1) this.children.push(c); return c;
};
N.prototype.getAttribute = function(k){ return k in this._attrs ? this._attrs[k] : null; };
N.prototype.setAttribute = function(k,v){ this._attrs[k] = String(v); };
N.prototype.removeAttribute = function(k){ delete this._attrs[k]; };
N.prototype.hasAttribute = function(k){ return k in this._attrs; };
N.prototype.hasAttributes = function(){ for (var k in this._attrs) return true; return false; };
N.prototype.getBoundingClientRect = function(){ return this._vis ? { width: 20, height: 20, left: 400, top: 400, right: 420, bottom: 420 } : { width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 }; };
N.prototype.contains = function(o){ var p = o; while (p){ if (p === this) return true; p = p.parentNode; } return false; };
N.prototype.querySelectorAll = function(sel) {
  var out = [];
  function walk(el) {
    for (var i = 0; i < el.children.length; i++) {
      var c = el.children[i];
      if (sel.indexOf('placeholder') !== -1) {
        if ('placeholder' in c._attrs || 'title' in c._attrs || 'aria-label' in c._attrs || 'data-tooltip' in c._attrs) out.push(c);
      } else if (sel.indexOf('input-cancel-button') !== -1) {
        if (c._attrs['data-testid'] === 'input-cancel-button') out.push(c);
      }
      walk(c);
    }
  }
  walk(this); return out;
};
var body = new N(1, 'BODY');
var splitP = new N(1, 'P');
var s0 = new N(3, '', 'Show '); var s1 = new N(3, '', '3'); var s2 = new N(3, '', ' earlier steps');
splitP.appendChild(s0); splitP.appendChild(s1); splitP.appendChild(s2); body.appendChild(splitP);
var slugP = new N(1, 'SPAN');
slugP.appendChild(new N(3, '', 'com')); slugP.appendChild(new N(3, '', 'pact')); body.appendChild(slugP);
var btn = new N(1, 'BUTTON'); btn.setAttribute('aria-label', 'Stop generating'); body.appendChild(btn);
var txtSpan = new N(1, 'SPAN'); var txtN = new N(3, '', 'Settings'); txtSpan.appendChild(txtN); body.appendChild(txtSpan);
var cancelA = new N(1, 'BUTTON'); cancelA.setAttribute('data-testid', 'input-cancel-button'); body.appendChild(cancelA);
var cancelB = new N(1, 'BUTTON'); cancelB.setAttribute('data-testid', 'input-cancel-button'); cancelB._vis = false; body.appendChild(cancelB);
var _obs = [];
function MutationObserver(cb){ this._cb = cb; _obs.push(this); }
MutationObserver.prototype.observe = function(){}; MutationObserver.prototype.disconnect = function(){}; MutationObserver.prototype.takeRecords = function(){ return []; };
window.MutationObserver = MutationObserver;
window.setInterval = function(){ return 1; }; window.clearInterval = function(){};
window.setTimeout = function(){ return 1; }; window.clearTimeout = function(){};
var document = {
  readyState: 'complete', hidden: false, documentElement: new N(1, 'HTML'), body: body,
  createElement: function(t){ return new N(1, t.toUpperCase()); },
  getElementById: function(){ return null; }, querySelector: function(){ return null; },
  querySelectorAll: function(s){ return body.querySelectorAll(s); },
  addEventListener: function(){}, removeEventListener: function(){}
};
window.document = document;
%%BUNDLE%%
function assertEq(name, a, b){ if (a !== b) throw new Error(name + ': actual=' + JSON.stringify(a) + ' expect=' + JSON.stringify(b)); }
// 1. 拆句初始翻译 + 数字更新重译
assertEq('拆句初始', s0.nodeValue, '显示更早的 3 个步骤');
assertEq('拆句清尾', s1.nodeValue, '');
s1.nodeValue = '4';
_obs[0]._cb([{ type: 'characterData', target: s1 }]);
assertEq('拆句数字更新', s0.nodeValue, '显示更早的 4 个步骤');
assertEq('拆句数字归空', s1.nodeValue, '');
// 2. 纯小写拆句保护（如 /compact 命令名）
assertEq('纯小写拆句保护', slugP.textContent, 'compact');
// 3. 框架移除属性 / 改写文本后切回英文，绝不复活旧属性或覆盖新文本
assertEq('按钮属性已翻', btn.getAttribute('aria-label'), '停止生成');
btn.removeAttribute('aria-label');
_obs[0]._cb([{ type: 'attributes', target: btn }]);
txtN.nodeValue = 'Custom User Label';
window.__agy_zh_enabled = false;
assertEq('已删属性不复活', btn.getAttribute('aria-label'), null);
assertEq('已改文本不被旧英文覆写', txtN.nodeValue, 'Custom User Label');
"""
        with tempfile.TemporaryDirectory() as td:
            reg_fp = Path(td) / "js_reg.js"
            reg_fp.write_text(js_reg.replace("%%BUNDLE%%", bundle_full["script"]), encoding="utf-8")
            rj = subprocess.run([js_runner, str(reg_fp)], capture_output=True, text=True)
            if rj.returncode != 0:
                fail(f"JS 引擎边界回归测试失败: {(rj.stderr or rj.stdout).strip()}")
                return

    ok("transcript.jsonl 增量解析、签名短路、模型推断、JS 边界回归与脚本参数防呆验证通过")


def check_readme_tree():
    """核对 README.md 目录结构与 Git 跟踪文件清单一致，防止增删文件后文档脱节。"""
    readme_p = ROOT / "README.md"
    if not readme_p.exists() or not (ROOT / ".git").exists():
        return
    git_bin = shutil.which("git")
    if not git_bin:
        return
    r = subprocess.run([git_bin, "-c", "core.quotepath=false", "ls-files"], cwd=str(ROOT), capture_output=True, text=True)
    if r.returncode != 0:
        return
    tracked = {line.strip() for line in r.stdout.splitlines() if line.strip() and "/" not in line.strip()}
    src = readme_p.read_text(encoding="utf-8")
    m = re.search(r"## 目录结构[\s\S]*?```text\n([\s\S]*?)```", src)
    if not m:
        warn("README.md 未找到「## 目录结构」代码块")
        return
    listed = set()
    for line in m.group(1).splitlines():
        mm = re.match(r"^[├└]──\s+(\S+)", line.strip())
        if mm:
            listed.add(mm.group(1))
    missing = sorted(tracked - listed)
    extra = sorted(listed - tracked)
    if missing:
        fail(f"README.md 目录结构缺少仓库文件: {missing}")
    elif extra:
        warn(f"README.md 目录结构含未跟踪文件: {extra}")
    else:
        ok(f"README.md 目录结构与仓库文件一致（共 {len(tracked)} 个文件）")


def main():
    check_dict()
    check_js()
    check_python()
    check_shell_scripts()
    check_bundle_and_js_syntax()
    check_incremental_parser()
    check_readme_tree()
    print("-" * 48)
    if ERRORS:
        print(f"自检失败：{len(ERRORS)} 项错误，{len(WARNINGS)} 项警告")
        return 1
    print(f"自检全部通过（{len(WARNINGS)} 项警告）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
