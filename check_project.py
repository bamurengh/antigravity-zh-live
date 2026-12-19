#!/usr/bin/env python3
"""Antigravity 汉化 — 质量、安全与行为回归自检脚本（纯标准库）。"""

import json, os, py_compile, re, shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT, ERRORS, WARNINGS = Path(__file__).parent.resolve(), [], []
def fail(m): ERRORS.append(m); print(f"❌ {m}")
def warn(m): WARNINGS.append(m); print(f"⚠️  {m}")
def ok(m): print(f"✅ {m}")

def check_dict():
    data = json.loads((ROOT / "dict.json").read_text(encoding="utf-8-sig"))
    entries = {k: v for k, v in data.items() if not k.startswith("_")}
    (fail if len(entries) < 1000 else ok)(f"dict.json 有效词条 {len(entries)} 条")
    bad = [k for k, v in entries.items() if not isinstance(v, str) or not v.strip() or k != k.strip() or len(k) < 2 or not re.search(r"[A-Za-z]", k)]
    if bad: fail(f"无效词条 {len(bad)} 条: {bad[:5]}")
    low = {}
    for k, v in entries.items(): low.setdefault(k.lower(), []).append((k, v))
    conf = {kl: vs for kl, vs in low.items() if len({v for _, v in vs}) > 1}
    (fail(f"大小写译文冲突: {list(conf.items())[:5]}") if conf else ok("dict.json 无大小写译文冲突"))
    eff = [k for k in ("Minimal", "Low", "Medium", "High", "xHigh", "Extra High", "Extra", "Max") if k in entries]
    red = [g for vs in low.values() if len(vs) > 1 and len({v for _, v in vs}) == 1 for g in [[k for k, _ in vs if " " in k or (len(k) >= 4 and not re.match(r"^[a-z0-9_-]+$", k))]] if len(g) > 1]
    ent = [k for k in entries if re.search(r"&(?:amp|lt|gt|quot|nbsp);", k)]
    for lbl, arr in (("思考档位被翻译", eff), (f"冗余大小写键 {len(red)} 组", red[:3]), (f"HTML 实体键 {len(ent)} 条", ent[:3])):
        if arr: warn(f"{lbl}: {arr}")

def check_versions_and_syntax():
    js_src = (ROOT / "observer_plus.js").read_text(encoding="utf-8")
    if js_src.count("%%DICT%%") != 1 or not js_src.strip().endswith("(%%DICT%%);") or "%%CFG%%" not in js_src: fail("observer_plus.js 占位符契约异常")
    if r"[\s$]" in js_src: fail("observer_plus.js 含错误字符类 '[\\s$]'")
    ver = (re.search(r"ENGINE_VERSION\s*=\s*'([^']+)'", js_src) or [None, ""])[1]
    pver = (re.search(r'APP_VERSION\s*=\s*"([^"]+)"', (ROOT / "run_observer_plus.py").read_text(encoding="utf-8")) or [None, ""])[1]
    if not ver or ver != pver: fail(f"版本号不一致: js={ver} vs py={pver}")
    else:
        bad_v = [fn for fn in ("README.md", "deploy_to_launchagent.sh", "uninstall.sh") if not (mv := re.search(r"v(\d+\.\d+\.\d+)", "\n".join((ROOT / fn).read_text(encoding="utf-8").splitlines()[:5]))) or mv.group(1) != ver]
        (fail(f"版本号不一致（期望 v{ver}）: {bad_v}") if bad_v else ok(f"全仓库版本号一致（v{ver}）"))
    for py in ("doctor.py", "run_observer_plus.py", "check_project.py"): py_compile.compile(str(ROOT / py), doraise=True)
    bash = shutil.which("bash") or "/bin/bash"
    for sp in sorted(list(ROOT.glob("*.sh")) + list(ROOT.glob("*.command"))):
        if (r := subprocess.run([bash, "-n", str(sp)], capture_output=True, text=True)).returncode != 0: fail(f"{sp.name} 语法错误: {(r.stderr or r.stdout).strip()}")
    ok("Python / Shell / .command 语法校验通过")

def check_security_and_behavior():
    sys.path.insert(0, str(ROOT)); import doctor, run_observer_plus as rop
    assert rop.is_antigravity_page is doctor.is_antigravity_page
    assert doctor.is_antigravity_page({"type": "page", "url": "http://127.0.0.1:9222/c/abc"}) and doctor.is_antigravity_page({"type": "page", "url": "http://[::1]:9222/c/abc"})
    assert not any(doctor.is_antigravity_page(t) for t in ({"type": "page", "url": "http://127.0.0.1.evil.com/c/abc"}, {"type": "page", "url": "https://evil.com/", "title": "Antigravity"}, {"type": "page", "url": "devtools://devtools/bundled/inspector.html"}))
    for bad in (("example.com", 9222, "/x"), ("127.0.0.1", 0, "/x"), ("127.0.0.1", 9222, "/x\r\nEvil: 1")):
        try: doctor.MiniWS(*bad); fail(f"MiniWS 未拦截: {bad}")
        except ValueError: pass
    ok("安全边界校验通过（本地页面隔离 + MiniWS 防注入）")

    assert rop.format_model_name("gemini-4-neon-xhigh") == "Gemini 4 Neon (xHigh)" and rop.infer_context_limit("Opus 4.5") == 200000 and rop.infer_context_limit("gemini-4-neon-high") == 512000
    cid = "11111111-2222-3333-4444-555555555555"; rop._TRANSCRIPT_CACHE.pop(cid, None)
    with tempfile.TemporaryDirectory() as td:
        tp = Path(td) / "t.jsonl"
        l1 = json.dumps({"type": "USER_INPUT", "source": "USER_EXPLICIT", "created_at": "2026-11-27T10:00:00Z"}) + "\n"
        l2 = json.dumps({"source": "MODEL", "model": "gemini-4-neon\x00-medium", "input_tokens": 1000, "cache_read_tokens": 4000, "output_tokens": 200, "created_at": "2026-11-27T10:00:01Z", "status": "DONE", "step_index": '<img onerror=1>'}) + "\n"
        l3 = json.dumps({"source": "MODEL", "model": "gemini-4-neon-medium", "input_tokens": 500, "cache_read_tokens": 5200, "output_tokens": 300, "created_at": "2026-11-27T10:00:04Z", "status": "DONE", "step_index": 2}) + "\n"
        tp.write_text(l1 + l2, encoding="utf-8"); m1 = rop.parse_transcript_metrics(cid, tp)
        assert m1 and m1["contextTokens"] == 5000 and m1["recentSteps"][0]["step"] == 1 and "\x00" not in m1["modelName"]
        st0 = tp.stat(); tp.write_text(l1 + l2.replace("4000", "4500"), encoding="utf-8"); os.utime(tp, ns=(st0.st_atime_ns, st0.st_mtime_ns + 1_000_000))
        assert rop.parse_transcript_metrics(cid, tp)["contextTokens"] == 5500
        tp.write_text(l1 + l2, encoding="utf-8"); os.utime(tp, ns=(st0.st_atime_ns, st0.st_mtime_ns + 2_000_000)); rop.parse_transcript_metrics(cid, tp)
        with open(tp, "a", encoding="utf-8") as f: f.write(l3 + '{"partial": ')
        m2 = rop.parse_transcript_metrics(cid, tp); assert m2["contextTokens"] == 5700 and m2["totalOutputTokens"] == 500 and not rop._TRANSCRIPT_CACHE[cid].raw_incomplete
        tp.write_text(l1 + l2 + l3 + json.dumps({"type": "GENERIC", "source": "MODEL", "created_at": "2026-11-27T10:00:05Z", "status": "DONE"}) + "\n", encoding="utf-8")
        rop.parse_transcript_metrics(cid, tp); assert rop._TRANSCRIPT_CACHE[cid].raw_incomplete
        tp.write_text(l1 + l2 + '{"long_padding_1234567890": ', encoding="utf-8"); st2 = tp.stat(); os.utime(tp, ns=(st2.st_atime_ns, st2.st_mtime_ns + 3_000_000)); rop.parse_transcript_metrics(cid, tp)
        tp.write_text(l1 + l2.replace("4000", "4600") + '{"p":1', encoding="utf-8"); os.utime(tp, ns=(st2.st_atime_ns, st2.st_mtime_ns + 4_000_000))
        assert rop.parse_transcript_metrics(cid, tp)["contextTokens"] == 5600
        bdict = Path(td) / "d.json"; bdict.write_bytes(b"\xef\xbb\xbf" + json.dumps({"Test */ \u2028": "测试 */ \u2028"}, ensure_ascii=False).encode("utf-8"))
        sb = rop.build_injection_bundle(ROOT / "observer_plus.js", bdict); assert sb["entries_count"] == 1 and "\u2028" not in sb["script"]
        p0, s0, _ = rop.build_metrics_if_changed(None, None); assert p0 is not None and rop.build_metrics_if_changed(None, s0)[0] is None
    rop._TRANSCRIPT_CACHE.pop(cid, None)

    bash = shutil.which("bash") or "/bin/bash"
    assert subprocess.run([bash, str(ROOT / "uninstall.sh"), "--keep-dic"], capture_output=True).returncode != 0
    assert subprocess.run([bash, str(ROOT / "deploy_to_launchagent.sh"), "--no-metrics", "--metrics-only"], capture_output=True).returncode != 0

    jsc = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
    runner = shutil.which("node") or (jsc if Path(jsc).exists() else None)
    if not runner: warn("未找到 node/jsc，跳过 JS 回归"); return
    bundle = rop.build_injection_bundle(ROOT / "observer_plus.js", ROOT / "dict.json")["script"]
    reg_js = r"""
const window = globalThis; Object.assign(window, { window, location: { pathname: '/c/11111111-2222-3333-4444-555555555555' }, performance: { timeOrigin: 1 }, localStorage: { getItem: () => null, setItem() {} }, history: { pushState() {}, replaceState() {} }, getComputedStyle: () => ({ display: 'flex', flexDirection: 'row', backgroundColor: 'rgb(20,20,20)', justifyContent: '' }), setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} });
const console = { log() {}, warn() {} }; window.console = console;
class N {
  constructor(t, tag = '', txt = '') { Object.assign(this, { nodeType: t, tagName: tag, id: '', className: '', isContentEditable: false, isConnected: true, parentNode: null, parentElement: null, firstChild: null, nextSibling: null, childNodes: [], children: [], _a: Object.create(null), _t: txt, style: {}, classList: { toggle() {}, contains: () => false } }); }
  get nodeValue() { return this.nodeType === 3 ? this._t : null; } set nodeValue(v) { if (this.nodeType === 3) this._t = String(v); }
  get textContent() { return this.nodeType === 3 || !this.childNodes.length ? this._t : this.childNodes.map(c => c.textContent).join(''); } set textContent(v) { this.childNodes = []; this.children = []; this.firstChild = null; this._t = String(v); }
  appendChild(c) { c.parentNode = this; c.parentElement = this.nodeType === 1 ? this : null; if (this.childNodes.length) this.childNodes.at(-1).nextSibling = c; else this.firstChild = c; this.childNodes.push(c); if (c.nodeType === 1) this.children.push(c); return c; }
  getAttribute(k) { return k in this._a ? this._a[k] : null; } setAttribute(k, v) { this._a[k] = String(v); } removeAttribute(k) { delete this._a[k]; }
  hasAttributes() { return Object.keys(this._a).length > 0; }
  contains(o) { for (let p = o; p; p = p.parentNode) if (p === this) return true; return false; }
  querySelectorAll(sel) { const o = [], w = e => { for (const c of e.children) { if (sel.includes('placeholder') && ('placeholder' in c._a || 'title' in c._a || 'aria-label' in c._a || 'data-tooltip' in c._a)) o.push(c); w(c); } }; w(this); return o; }
}
const body = new N(1, 'BODY'), sp = new N(1, 'P'), s0 = new N(3, '', 'Show '), s1 = new N(3, '', '3'), s2 = new N(3, '', ' earlier steps');
[s0, s1, s2].forEach(c => sp.appendChild(c)); body.appendChild(sp);
const slug = new N(1, 'SPAN'); [new N(3, '', 'com'), new N(3, '', 'pact')].forEach(c => slug.appendChild(c)); body.appendChild(slug);
const btn = new N(1, 'BUTTON'); btn.setAttribute('aria-label', 'Stop generating'); body.appendChild(btn);
const tn = new N(3, '', 'Settings'), qn = new N(3, '', 'Your quota for Gemini 4 resets 2h 15m.'), qn2 = new N(3, '', 'Your quota for this model resets at 3:00 PM.'), fn = new N(3, '', '3 files changed'), dn = new N(3, '', '2h 15m'), sn = new N(3, '', 'Run commands in sandbox; ask before sensitive operations.'), rn = new N(3, '', 'Ran command: Unit test execution (`npm test`)'), mn = new N(3, '', '3 models selected'), zn = new N(3, '', 'Snoozed "Daily check"'), un = new N(3, '', 'Using computer · Thinking (5s)…'), pn = new N(3, '', 'Updated 2 plugins'), in1 = new N(3, '', 'You have a conversation in progress. Updating will interrupt it, and it will automatically resume once the update completes.');
for (const n of [tn, qn, qn2, fn, dn, sn, rn, mn, zn, un, pn, in1]) { const e = new N(1, 'SPAN'); e.appendChild(n); body.appendChild(e); }
const _obs = [], ids = Object.create(null); window.MutationObserver = class { constructor(cb) { this._cb = cb; _obs.push(this); } observe() {} disconnect() {} takeRecords() { return []; } };
const mBtn = new N(1, 'BUTTON'); mBtn.setAttribute('data-testid', 'model-selector-trigger'); const mRow = new N(1, 'DIV'); mRow.appendChild(mBtn); mRow.appendChild(new N(1, 'SPAN')); body.appendChild(mRow); mRow.insertBefore = n => mRow.appendChild(n);
const mk = t => { const n = new N(1, t.toUpperCase()); n.addEventListener = (ev, fn) => ((n._ev ||= {})[ev] = fn); n.attachShadow = () => ({ set innerHTML(_) { for (const id of ['w','p','pb','c','rs','rg','ct','md','sd','st']) ids[id] = mk('div'); }, getElementById: id => ids[id] || null }); return n; };
const document = { readyState: 'complete', hidden: false, documentElement: new N(1, 'HTML'), body, createElement: mk, getElementById: id => ids[id] || null, querySelector: () => null, querySelectorAll: s => s.includes('model-selector-trigger') ? [mBtn] : body.querySelectorAll(s), addEventListener() {}, removeEventListener() {} };
window.document = document;
%%BUNDLE%%
const eq = (n, a, b) => { if (a !== b) throw new Error(n + ': ' + JSON.stringify(a) + ' !== ' + JSON.stringify(b)); };
eq('拆句初始', s0.nodeValue, '显示更早的 3 个步骤'); s1.nodeValue = '4'; _obs[0]._cb([{ type: 'characterData', target: s1 }]); eq('拆句数字更新', s0.nodeValue, '显示更早的 4 个步骤');
eq('纯小写命令保护', slug.textContent, 'compact'); eq('按钮属性翻译', btn.getAttribute('aria-label'), '停止生成');
eq('配额直配', qn.nodeValue, '你的 Gemini 4 配额将在 2 小时 15 分钟 后重置。'); eq('配额时间点直配', qn2.nodeValue, '此模型的配额将于 3:00 PM 重置。'); eq('计数后缀', fn.nodeValue, '更改了 3 个文件'); eq('复合时长', dn.nodeValue, '2小时15分'); eq('权限说明翻译', sn.nodeValue, '在沙箱中运行命令；敏感操作前询问。');
eq('带摘要命令', rn.nodeValue, '已运行命令：Unit test execution (`npm test`)'); eq('多模型选中', mn.nodeValue, '已选择 3 个模型'); eq('延后提示', zn.nodeValue, '已延后「Daily check」');
eq('电脑使用状态', un.nodeValue, '正在使用电脑 · 思考中（5 秒）…'); eq('插件更新计数', pn.nodeValue, '已更新 2 个插件'); eq('2.42升级中断提示', in1.nodeValue, '当前有 1 个对话正在进行中。更新将中断该对话，并在更新完成后自动恢复。');
btn.removeAttribute('aria-label'); _obs[0]._cb([{ type: 'attributes', target: btn }]); tn.nodeValue = 'Custom Label'; window.__agy_zh_enabled = false;
eq('已删属性不复活', btn.getAttribute('aria-label'), null); eq('已改文本不覆写', tn.nodeValue, 'Custom Label');
window.__agy_update_metrics({ targetConvId: '11111111-2222-3333-4444-555555555555', primary: { convId: '11111111-2222-3333-4444-555555555555', modelName: '<img src=x onerror=alert(1)>', contextLimit: 100000, contextTokens: 60000, inputTokens: 10000, cacheTokens: 50000, lastOutputTokens: 200, lastTps: 50, avgTps: 50, lastTurnAvgTps: 50, lastTurnOutputTokens: 200, lastTurnSteps: 1, lastTurnDurationSec: 4, totalOutputTokens: 200, modelSteps: 1, updatedAt: 1, recentSteps: [{ step: 1, label: '<b>R1</b>', kind: '"><svg/onload=1>', ctx: 60000, out: 200, dt: 4, tps: 50 }] } });
ids.c._ev.click({ stopPropagation() {} }); const html = ids.pb.innerHTML || '';
if (html.includes('<img') || html.includes('<svg') || html.includes('<b>') || !html.includes('&lt;img')) throw new Error('HUD XSS 未转义');
let availW = 320;
const host = mRow.children.find(x => x.id === '__agy_metrics_host');
const chipNeed = () => (ids.rs.style.display === 'none' ? 0 : 18) + (ids.ct.style.display === 'none' ? 0 : ids.ct.textContent.length * 7 + 8) + (ids.st.textContent.length * 7 + 16);
Object.defineProperty(mRow, 'clientWidth', { get: () => 200 + availW }); Object.defineProperty(mRow, 'scrollWidth', { get: () => 200 + availW });
mRow.getBoundingClientRect = () => ({ left: 0, right: 200 + availW, width: 200 + availW, height: 32 });
ids.c.getBoundingClientRect = () => ({ left: 0, right: chipNeed(), width: chipNeed(), height: 28 });
host.getBoundingClientRect = () => { const w = host.style.display === 'none' ? 0 : Math.min(availW, chipNeed()); return { left: 0, right: w, width: w, height: 28 }; };
const pushM = u => window.__agy_update_metrics({ targetConvId: '11111111-2222-3333-4444-555555555555', primary: { convId: '11111111-2222-3333-4444-555555555555', modelName: 'Test', contextLimit: 100000, contextTokens: 60000, inputTokens: 10000, cacheTokens: 50000, lastOutputTokens: 200, lastTps: 50, avgTps: 50, lastTurnAvgTps: 50, lastTurnOutputTokens: 200, lastTurnSteps: 1, lastTurnDurationSec: 4, totalOutputTokens: 200, modelSteps: 1, updatedAt: u, recentSteps: [] } });
pushM(2); eq('宽屏完整显示', host.style.display, 'inline-flex'); eq('宽屏圆环可见', ids.rs.style.display, ''); eq('宽屏速度完整', ids.st.textContent, '上次平均 50 tok/s');
availW = 160; pushM(3); eq('中屏精简显示', host.style.display, 'inline-flex'); eq('中屏圆环可见', ids.rs.style.display, ''); eq('中屏速度精简', ids.st.textContent, '50 t/s');
availW = 120; pushM(4); eq('较窄优先完整TPS', host.style.display, 'inline-flex'); eq('较窄隐藏圆环', ids.rs.style.display, 'none'); eq('较窄完整TPS', ids.st.textContent, '上次平均 50 tok/s');
availW = 70; pushM(5); eq('窄屏保留精简TPS', host.style.display, 'inline-flex'); eq('窄屏隐藏圆环', ids.rs.style.display, 'none'); eq('窄屏精简TPS', ids.st.textContent, '50 t/s');
availW = 24; pushM(6); eq('极窄放不下自动隐藏', host.style.display, 'none');
availW = 320; pushM(7); eq('拉宽后自动恢复', host.style.display, 'inline-flex'); eq('拉宽恢复圆环', ids.rs.style.display, ''); eq('拉宽恢复完整速度', ids.st.textContent, '上次平均 50 tok/s');
mBtn.setAttribute('data-context-window', '1M'); pushM(8); eq('动态上下文窗口1M', ids.ct.textContent, '60.0K / 1M (6.0%)');
mBtn.removeAttribute('data-context-window'); pushM(9); eq('移除动态窗口回退', ids.ct.textContent, '60.0K / 100.0K (60.0%)');
"""
    with tempfile.TemporaryDirectory() as td:
        fp = Path(td) / "reg.js"; fp.write_text(reg_js.replace("%%BUNDLE%%", bundle), encoding="utf-8")
        r = subprocess.run([runner, str(fp)], capture_output=True, text=True)
        (fail(f"JS 回归失败: {(r.stderr or r.stdout).strip()}") if r.returncode != 0 else ok(f"全量行为、安全与 JS 注入包回归通过（注入包 {len(bundle.encode()) // 1024} KB）"))

def check_readme_tree():
    git = shutil.which("git")
    if not git or not (ROOT / ".git").exists(): return
    r = subprocess.run([git, "-c", "core.quotepath=false", "ls-files"], cwd=str(ROOT), capture_output=True, text=True)
    tracked = {f for l in r.stdout.splitlines() for f in [l.strip()] if f and "/" not in f and (ROOT / f).exists()}
    m = re.search(r"## 目录结构[\s\S]*?```text\n([\s\S]*?)```", (ROOT / "README.md").read_text(encoding="utf-8"))
    listed = {mm.group(1) for line in (m.group(1).splitlines() if m else ()) for mm in [re.match(r"^[├└]──\s+(\S+)", line.strip())] if mm}
    if tracked - listed: fail(f"README.md 缺少文件: {sorted(tracked - listed)}")
    elif listed - tracked: warn(f"README.md 含多余条目: {sorted(listed - tracked)}")
    else: ok(f"README.md 目录结构一致（{len(tracked)} 个文件）")

if __name__ == "__main__":
    check_dict(); check_versions_and_syntax(); check_security_and_behavior(); check_readme_tree()
    print("-" * 44 + f"\n自检{'失败' if ERRORS else '全部通过'}（{len(ERRORS)} 错 / {len(WARNINGS)} 警）"); sys.exit(1 if ERRORS else 0)
