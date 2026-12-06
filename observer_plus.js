/**
 * Antigravity 汉化 — DOM 翻译引擎与遥测 HUD（observer_plus.js）
 * ============================================================
 * 由 run_observer_plus.py 读取本文件，将词典占位符替换为 dict.json 内容，
 * 并通过本机 CDP Runtime.evaluate 注入页面运行。不修改 Antigravity 任何安装文件。
 *
 * 核心能力：
 *   ① 动态文案与短语切分   精确匹配 + 大小写兜底 + 正则模式 + 严格短语切分，不产中英混杂。
 *   ② 属性变化自动重译     监听 placeholder / title / aria-label / data-tooltip 变更。
 *   ③ WeakMap 防自触发     记录我方写入值与英文原值，支持免刷新中英切换与重译。
 *   ④ 代码块与富文本保护   TreeWalker 子树剪枝 + 祖先链防护，绝不误翻高亮代码 token。
 *   ⑤ 内嵌遥测小组件       Shadow DOM 隔离的上下文窗口占用与 Token 速度 HUD。
 *
 * 注入契约：
 *   · 词典占位符  位于文件末尾 IIFE 调用参数
 *   · 幂等标记    window.__agy_zh_injected
 *   · 跳过保护    script/style/code/pre/svg/kbd/samp、language-* 代码块、编辑器文本、路径与 URL
 */

(function(DICT) {
  'use strict';

  // ====== 幂等（与原版一致的契约）======
  if (window.__agy_zh_injected) {
    var prev = window.__agy_zh_stats;
    console.log('[汉化] 页面已注入过引擎，跳过。当前引擎: ' +
                (prev && prev.engine ? prev.engine : '未知'));
    return;
  }
  // 热升级前记录用户的中英开关状态，避免热重载把用户手动切到 EN 的页面强行切回中文
  var prevZhFlag = (typeof window.__agy_zh_flag === 'boolean') ? window.__agy_zh_flag : null;
  // 若页面里已有一个「旧版引擎实例」在跑，先把它的回调/监听停掉。
  // 否则热升级后两个实例并存：旧实例的闭包不认新标记，会继续按老规则改写文本，
  // 导致「切回英文」时部分内容被它重新翻回中文。
  try { if (typeof window.__agy_zh_uninstall === 'function') window.__agy_zh_uninstall(); } catch (e) {}
  window.__agy_zh_injected = true;

  if (!DICT || typeof DICT !== 'object') {
    console.warn('[汉化] 词典为空或格式错误，引擎未启动');
    window.__agy_zh_injected = false;
    return;
  }

  // ====== 配置 ======
  var CFG = {
    // false = 严格：整串必须被完全翻译，否则整串放弃（默认，绝不中英混杂）
    // true  = 宽松：允许残留少量英文（如 "Display Options" → "Display 选项"）
    allowPartialPhrases: false,
    budgetMs: 12,         // 单批处理时间预算（<16ms，兼顾流畅度与大列表瞬时翻译）
    maxScanNodes: 20000   // 单次遍历节点上限
  };

  // ====== 建词典（_meta 再兜一层；支持可选的 _config 覆盖）======
  var dict = {};
  var dictLower = {};
  var dictCount = 0;
  var singleWordBuckets = {};  // 按首字符分桶的不含空格词条（按长度降序），加速 matchRun
  (function buildDict() {
    for (var k in DICT) {
      if (!Object.prototype.hasOwnProperty.call(DICT, k)) continue;
      if (k === '_meta') continue;
      if (k === '_config') {
        if (DICT[k] && typeof DICT[k] === 'object') {
          for (var c in DICT[k]) {
            if (Object.prototype.hasOwnProperty.call(CFG, c)) CFG[c] = DICT[k][c];
          }
        }
        continue;
      }
      var v = DICT[k];
      if (typeof k !== 'string' || typeof v !== 'string') continue;
      var kk = k.trim();
      if (kk.length < 2 || !/[a-zA-Z]/.test(kk)) continue;
      if (!Object.prototype.hasOwnProperty.call(dict, kk)) dictCount++;
      dict[kk] = v;
      if (kk.length >= 4 || kk.indexOf(' ') !== -1) {
        var kl = kk.toLowerCase();
        if (!Object.prototype.hasOwnProperty.call(dictLower, kl)) dictLower[kl] = v;
      }
      if (kk.indexOf(' ') === -1) {
        var ch0 = kk.charAt(0);
        if (!singleWordBuckets[ch0]) singleWordBuckets[ch0] = [];
        singleWordBuckets[ch0].push(kk);
      }
    }
    for (var ch in singleWordBuckets) {
      singleWordBuckets[ch].sort(function(a, b) { return b.length - a.length; });
    }
    // 释放原始词典参数引用，便于 V8 GC 尽早回收冗余对象
    DICT = null;
  })();

  // 只读暴露，供 doctor.py 审计覆盖率（不参与翻译决策）
  try { window.__agy_dict = dict; } catch (e) {}

  // ====== 常量 ======
  var ENGINE_VERSION = '0.4.0';          // 引擎版本：语义变化时递增，供注入器判断是否需要热替换
  var DICT_SIG = '%%DICT_SIG%%';         // 词典签名：词典热重载时变更，供注入器判断热替换
  var INIT_ZH = '%%INIT_ZH%%' !== 'false';
  var INIT_HUD = '%%INIT_HUD%%' !== 'false';
  var MODEL_LIMITS_CFG = %%MODEL_LIMITS%%;
  var MARK = typeof Symbol === 'function' ? Symbol('zh') : '__zh_mark__';
  var TR_ATTRS = ['placeholder', 'title', 'aria-label', 'data-tooltip'];
  // 极短高歧义词：只有作为元素内唯一文本（不含相邻拆句节点、不带前后空格拼接）时才允许翻译，
  // 避免 React 拆句（如 "No " + "automations" + " yet"）被误翻成 "否 自动化任务 yet"。
  var AMBIGUOUS_SHORT = { No: 1, Yes: 1, On: 1, Off: 1, In: 1, Or: 1, To: 1, You: 1 };
  // 整棵子树跳过（既不翻文本也不翻属性，用于 TreeWalker 直接 FILTER_REJECT 剪枝）
  var PRUNE_TAGS = {
    SCRIPT: 1, STYLE: 1, CODE: 1, PRE: 1, SVG: 1, KBD: 1, SAMP: 1
  };
  // 文本跳过标签（包含表单控件：跳过其内部文本，但允许翻译其自身 placeholder / aria-label）
  var SKIP_TAGS = {
    SCRIPT: 1, STYLE: 1, CODE: 1, PRE: 1, TEXTAREA: 1, SVG: 1,
    INPUT: 1, SELECT: 1, OPTION: 1, KBD: 1, SAMP: 1
  };
  var PRUNE_ANCESTOR_SEL = '#__agy_metrics_host, code, pre, svg, script, style, kbd, samp, [class*="language-"]';
  var SKIP_TEXT_ANCESTOR_SEL = '#__agy_metrics_host, code, pre, svg, textarea, [contenteditable="true"], [class*="language-"]';
  var HAS_WEAKMAP = typeof WeakMap === 'function';
  var HAS_WEAKSET = typeof WeakSet === 'function';

  // ====== 文本保护：这些内容绝不动 ======
  function looksLikeCode(t) {
    if (/[{};=<>]/.test(t) && t.length > 20) return true;
    if (/^(\/\/|\/\*|\*|\.|#|@)/.test(t)) return true;
    if (/^(function|var|let|const|import|export|class|def)\s/.test(t)) return true;
    if (/^[\w.-]+\.(js|json|ts|tsx|css|md|py|html|ya?ml|toml)$/i.test(t)) return true;
    if (/^[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(t)) return true;
    if (/\b[a-z]+\([^)]*\)\s*\{/.test(t)) return true;
    return false;
  }
  function looksLikeData(t) {
    if (/^https?:\/\//.test(t)) return true;
    if (/^[\/~]/.test(t)) return true;
    if (/^\d+(\.\d+)*$/.test(t)) return true;
    if (/^[\w.+-]+@[\w.-]+$/.test(t)) return true;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(t)) return true;
    return false;
  }
  function isPrunableElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.id === '__agy_metrics_host') return true;
    if (PRUNE_TAGS[el.tagName]) return true;
    var cls = el.className;
    if (typeof cls === 'string' && cls.indexOf('language-') !== -1) return true;
    return false;
  }
  function isSkippableParent(el) {
    if (!el) return true;
    if (el.id === '__agy_metrics_host') return true;
    if (SKIP_TAGS[el.tagName]) return true;
    var cls = el.className;
    if (typeof cls === 'string' && cls.indexOf('language-') !== -1) return true;
    if (el.isContentEditable) return true;
    try {
      if (el.closest && el.closest(SKIP_TEXT_ANCESTOR_SEL)) return true;
    } catch (e) {}
    return false;
  }

  // ====== 短语切分翻译（本版核心增强）======
  // 用捕获组切分：奇数下标是英文片段，偶数下标是「它前面的分隔符」，
  // 这样分隔符（空格/标点）始终跟着它所属的片段，不会变成独立片段导致重复空格。
  var SPLIT_RE = /([A-Za-z][A-Za-z'’.\-]*)/;

  /**
   * 在一段连续英文里做贪心最长匹配。
   * 返回 { text: 已翻译片段, tail: 未能识别的残留原文 }
   * 关键：tail 必须原样返回，否则严格模式无法发现"中英混杂"。
   */
  function matchRun(text) {
    // 快路径：O(1) 哈希精确命中整个英文词片段
    if (Object.prototype.hasOwnProperty.call(dict, text)) {
      return { text: dict[text], tail: '' };
    }
    var produced = '', tail = '', i = 0, guard = 0;
    while (i < text.length && guard++ < 128) {
      var best = null;
      var bucket = singleWordBuckets[text.charAt(i)];
      if (bucket) {
        var rem = text.length - i;
        for (var j = 0; j < bucket.length; j++) {
          var k = bucket[j];
          if (k.length > rem) continue;
          if (text.substr(i, k.length) !== k) continue;
          var after = text.charAt(i + k.length);
          if (after && /[A-Za-z0-9]/.test(after)) continue;   // 必须在词边界结束
          best = k;                                           // 已按长度降序，首个命中即最长
          break;
        }
      }
      if (best) { produced += dict[best]; i += best.length; }
      else {
        // 未命中：原样收进 tail，保证「原文 = produced + tail」
        tail += text.charAt(i);
        i++;
      }
    }
    return { text: produced, tail: tail };
  }

  /**
   * 整串翻译：按「英文片段 / 前导分隔符」配对处理。
   *
   * 拼接规则（决定空格保留与否）：
   *   · 两侧都是我方译文 → 直接粘连（"对话"+"历史" = "对话历史"）
   *   · 未命中的原始英文夹在中间 → 两侧补空格（"设置 in 设置"）
   *   · 原文里译文前面的标点 / 空格 → 原样保留（"加载, 更早的"）
   *   · 其余情况紧凑拼接，避免出现重复空格
   *
   * 严格模式（默认）：只要还有英文残留就整串放弃，绝不产出中英混杂。
   */
  function translatePhrase(src) {
    var parts = src.split(SPLIT_RE);
    var out = '', leftover = '', changed = false;
    var seg = [];   // {t: 片段文本, tr: 是否我方译文, sep: 是否带原文前导分隔符}

    for (var i = 1; i < parts.length; i += 2) {
      var p = parts[i];                     // 英文片段（奇数下标）
      var lead = parts[i - 1] || '';        // 它前面的分隔符（偶数下标）
      var r = matchRun(p);
      changed = true;
      if (r.text) seg.push({ t: r.text, tr: true, sep: lead });
      if (r.tail) {
        var remAlpha = r.tail.replace(/\d+/g, '');   // 纯数字是运行时动态值，不算混杂
        if (!CFG.allowPartialPhrases && /[A-Za-z0-9]/.test(remAlpha)) return null;  // 严格模式早停
        seg.push({ t: r.tail, tr: false, sep: r.text ? '' : lead });
        leftover += remAlpha;
      }
    }
    if (!changed || !seg.length) return null;
    if (!CFG.allowPartialPhrases && /[A-Za-z0-9]/.test(leftover)) return null;

    // 关键：原文里的空格（sep）不能无条件保留。
    // 英文靠空格分词，但中文不需要 —— "Conversation History" 的两段各自译为
    // 「对话」「历史」，中间那个原文空格必须丢掉，否则渲染成「对话 历史」。
    // 规则：相邻两侧都是我方译文，分隔符仅为纯空白，且交界处是中文/数字，就去掉空格。
    for (var k = 0; k < seg.length; k++) {
      var s = seg[k];
      if (k > 0) {
        var prev = seg[k - 1];
        var prevCh = out.slice(-1);
        var nextCh = s.t.charAt(0);
        var sepIsBlank = !s.sep || /^\s+$/.test(s.sep);
        var collapse = prev.tr && s.tr && sepIsBlank && /[\u4e00-\u9fa5\d]/.test(prevCh) && /[\u4e00-\u9fa5\d]/.test(nextCh);
        if (collapse) {
          out = out.replace(/\s+$/, '');
        } else if (s.sep) {
          out += s.sep;                       // 原文的分隔符照旧保留
        }
      } else if (s.sep) {
        out += s.sep;
      }
      out += s.t;
    }
    // 保留最后一个英文片段之后的尾部标点（如 "Settings:" → "设置:"）
    var trail = parts[parts.length - 1];
    if (trail) out += trail;
    // 中文之间不留空格（兜底）
    out = out.replace(/([\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, '$1');
    return out.trim();
  }

  // 将英文时长（如 "4 hours, 45 minutes" / "6d 23h"）转为中文
  function translateDuration(s) {
    return String(s)
      .replace(/\b(\d+)\s*days?\b/g, '$1 天')
      .replace(/\b(\d+)\s*hours?\b/g, '$1 小时')
      .replace(/\b(\d+)\s*minutes?\b/g, '$1 分钟')
      .replace(/\b(\d+)\s*mins?\b/g, '$1 分钟')
      .replace(/\b(\d+)\s*seconds?\b/g, '$1 秒')
      .replace(/\b(\d+)\s*secs?\b/g, '$1 秒')
      .replace(/\b(\d+)d\b/g, '$1 天')
      .replace(/\b(\d+)h\b/g, '$1 小时')
      .replace(/\b(\d+)m\b/g, '$1 分钟')
      .replace(/\b(\d+)s\b/g, '$1 秒')
      .replace(/,\s*/g, ' ');
  }

  function lookupWord(w) {
    if (Object.prototype.hasOwnProperty.call(dict, w)) return dict[w];
    var wl = w.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(dictLower, wl)) return dictLower[wl];
    return w;
  }

  // ====== 正则模式匹配：处理含动态数字/时间的 UI 文本 ======
  var PATTERNS = [
    // 额度刷新时间（含英文时长中文化）
    [/^You have used some of your weekly limit, it will fully refresh in (.+)\.$/, function(m) { return '你已使用了部分每周额度，将在 ' + translateDuration(m[1]) + ' 后完全刷新。'; }],
    [/^You have used some of your 5-hour limit, it will fully refresh in (.+)\.$/, function(m) { return '你已使用了部分五小时额度，将在 ' + translateDuration(m[1]) + ' 后完全刷新。'; }],
    // 文件变更数
    [/^(\d+) files? changed$/, function(m) { return '更改了 ' + m[1] + ' 个文件'; }],
    // 思考/工作/运行时间（精确单位与复合时长优先）
    [/^Thought for (\d+)s$/, function(m) { return '思考了 ' + m[1] + ' 秒'; }],
    [/^Thinking for (\d+)s$/, function(m) { return '正在思考 ' + m[1] + ' 秒'; }],
    [/^Worked for (\d+)s$/, function(m) { return '工作了 ' + m[1] + ' 秒'; }],
    [/^Worked for (\d+)m$/, function(m) { return '工作了 ' + m[1] + ' 分钟'; }],
    [/^Thought for (\d+)m$/, function(m) { return '思考了 ' + m[1] + ' 分钟'; }],
    [/^Thinking for (\d+)m$/, function(m) { return '正在思考 ' + m[1] + ' 分钟'; }],
    [/^Worked for ((?:\d+[dhms]\s*)+)\s*·\s*(.+)$/, function(m) { return '工作了 ' + translateDuration(m[1]).trim() + ' · ' + m[2]; }],
    [/^Thought for ((?:\d+[dhms]\s*)+)$/, function(m) { return '思考了 ' + translateDuration(m[1]).trim(); }],
    [/^Thinking for ((?:\d+[dhms]\s*)+)$/, function(m) { return '正在思考 ' + translateDuration(m[1]).trim(); }],
    [/^Worked for ((?:\d+[dhms]\s*)+)$/, function(m) { return '工作了 ' + translateDuration(m[1]).trim(); }],
    [/^Running for ((?:\d+[dhms]\s*)+)$/, function(m) { return '已运行 ' + translateDuration(m[1]).trim(); }],
    [/^Still thinking, (\d+) seconds?$/, function(m) { return '仍在思考，已耗时 ' + m[1] + ' 秒'; }],
    // 独立复合时长（如步骤/状态栏的 1m 53s、2h 15m）
    [/^(\d+)h (\d+)m$/, function(m) { return m[1] + '小时' + m[2] + '分'; }],
    [/^(\d+)m (\d+)s$/, function(m) { return m[1] + '分' + m[2] + '秒'; }],
    [/^(\d+)d (\d+)h$/, function(m) { return m[1] + '天' + m[2] + '小时'; }],
    [/^(\d+)d (\d+)h (\d+)m left$/, function(m) { return '剩余 ' + m[1] + ' 天 ' + m[2] + ' 小时 ' + m[3] + ' 分钟'; }],
    [/^(\d+)h (\d+)m left$/, function(m) { return '剩余 ' + m[1] + ' 小时 ' + m[2] + ' 分钟'; }],
    // 命令运行数
    [/^Ran (\d+) commands?$/, function(m) { return '运行了 ' + m[1] + ' 条命令'; }],
    // 探索任务/文件数
    [/^Explored (\d+) tasks?$/, function(m) { return '探索了 ' + m[1] + ' 个任务'; }],
    [/^Explored (\d+) files?$/, function(m) { return '浏览了 ' + m[1] + ' 个文件'; }],
    // Show N breakdowns / more
    [/^Show (\d+) breakdowns?$/, function(m) { return '显示 ' + m[1] + ' 项明细'; }],
    [/^Show (\d+) earlier steps?$/, function(m) { return '显示更早的 ' + m[1] + ' 个步骤'; }],
    [/^Show (\d+) more$/, function(m) { return '显示更多 ' + m[1] + ' 项'; }],
    [/^See (\d+) more plugins?$/, function(m) { return '查看更多 ' + m[1] + ' 个插件'; }],
    [/^See (\d+) more$/, function(m) { return '查看更多 ' + m[1] + ' 项'; }],
    [/^Filter skills and rules: (.+)$/, function(m) { return '筛选技能与规则：' + lookupWord(m[1]); }],
    [/^More actions for (.+)$/, function(m) { return m[1] + ' 的更多操作'; }],
    [/^More options for (.+)$/, function(m) { return m[1] + ' 的更多选项'; }],
    [/^Details for (.+)$/, function(m) { return m[1] + ' 详情'; }],
    [/^Global: Installed in (.+)$/, function(m) { return '全局：安装于 ' + m[1]; }],
    // N tools enabled
    [/^(\d+) tools? enabled$/, function(m) { return '已启用 ' + m[1] + ' 个工具'; }],
    // See all (N)
    [/^See all \((\d+)\)$/, function(m) { return '查看全部 (' + m[1] + ')'; }],
    // 配额重置、储备重置与原生上下文窗口指示器（2.38+）
    [/^Context window about (\d+(?:\.\d+)?)% full, compacted since the last response$/, function(m) { return '上下文窗口已用约 ' + m[1] + '%（上次回复后已压缩）'; }],
    [/^Context window (\d+(?:\.\d+)?)% full$/, function(m) { return '上下文窗口已用 ' + m[1] + '%'; }],
    [/^(\d+(?:\.\d+)?)% of the context window used$/, function(m) { return '已使用 ' + m[1] + '% 的上下文窗口'; }],
    [/^(\d+(?:\.\d+)?)% used$/, function(m) { return '已使用 ' + m[1] + '%'; }],
    [/^([\d.,]+[KM]?)\s+of\s+([\d.,]+[KM]?)\s+tokens$/i, function(m) { return '已用 ' + m[1] + ' / ' + m[2] + ' tokens'; }],
    [/^Use banked reset \((\d+) left\)$/, function(m) { return '使用储备重置（剩余 ' + m[1] + ' 次）'; }],
    [/^Individual quota reached\. .+ Resets in (.+)\.$/, function(m) { return '个人配额已用尽。请升级订阅以提高额度。将在 ' + translateDuration(m[1]) + ' 后重置。'; }],
    [/^Your quota for (.+) has been reached\. Switch to another available model to continue\.$/, function(m) { return '你的 ' + m[1] + ' 配额已用尽，请切换至其他可用模型继续。'; }],
    [/^Your quota for (.+) will reset on (.+)\. Switch to another available model to continue\.$/, function(m) { return '你的 ' + m[1] + ' 配额将于 ' + m[2] + ' 重置，请切换至其他可用模型继续。'; }],
    [/^Your quota for (.+) has been reached\.$/, function(m) { return '你的 ' + m[1] + ' 配额已用尽。'; }],
    [/^Your quota for (.+) resets (.+)\.$/, function(m) { return '你的 ' + m[1] + ' 配额将在 ' + translateDuration(m[2]) + ' 后重置。'; }],
    [/^Your plan's baseline quota will refresh on (.+)\.$/, function(m) { return '你的套餐基础配额将于 ' + m[1] + ' 刷新。'; }],
    [/^You need (.+) AI Credits to send messages\. To continue using (.+) now, purchase more AI Credits\.$/, function(m) { return '需要 ' + m[1] + ' AI 额度才能发送消息。如需立即继续使用 ' + m[2] + '，请购买更多 AI 额度。'; }],
    [/^Your plan: (.+) · Trial$/, function(m) { return '你的套餐：' + m[1] + ' · 试用版'; }],
    [/^Your plan: (.+)$/, function(m) { return '你的套餐：' + m[1]; }],
    [/^Available AI credits: (.+)$/, function(m) { return '可用 AI 额度：' + m[1]; }],
    [/^Available on paid (.+) plans?\. Not included with your current plan\.$/, function(m) { return '仅限付费 ' + m[1] + ' 套餐使用，当前套餐未包含。'; }],
    [/^Resets in (.+)$/, function(m) { return translateDuration(m[1]) + '后重置'; }],
    [/^(\d+(?:\.\d+)?)% left$/, function(m) { return '剩余 ' + m[1] + '%'; }],
    // Media (date)
    [/^Media \((.+)\)$/, function(m) { return '媒体 (' + m[1] + ')'; }],
    // 排除数 / 更新时间
    [/^(\d+) excluded$/, function(m) { return '已排除 ' + m[1] + ' 项'; }],
    [/^Updated (\d+:\d+)$/, function(m) { return '更新于 ' + m[1]; }],
    // N task(s) running
    [/^(\d+) tasks? running$/, function(m) { return m[1] + ' 个任务运行中'; }],
    // 计划与步骤进度（2.34+）
    [/^Plan, (\d+) of (\d+) steps done$/, function(m) { return '计划，已完成 ' + m[1] + '/' + m[2] + ' 步'; }],
    [/^(\d+) of (\d+) steps done$/, function(m) { return '已完成 ' + m[1] + '/' + m[2] + ' 步'; }],
    [/^(\d+)\/(\d+) steps$/, function(m) { return m[1] + '/' + m[2] + ' 步'; }],
    [/^Turn (\d+) of (\d+)$/, function(m) { return '第 ' + m[1] + ' / ' + m[2] + ' 轮'; }],
    [/^No more older messages, showing (\d+) of (\d+)$/, function(m) { return '没有更早的消息了，已显示 ' + m[1] + '/' + m[2]; }],
    [/^Load older messages, showing (\d+) of (\d+)$/, function(m) { return '加载更早的消息，已显示 ' + m[1] + '/' + m[2]; }],
    // 2.34+ 选择器、设置页计数、快捷键 aria-label 与欢迎语
    [/^Welcome back, (.+)\. Where should we pick up\?$/, function(m) { return '欢迎回来，' + m[1] + '。我们从哪里继续？'; }],
    [/^Welcome to (.+)!$/, function(m) { return '欢迎使用 ' + m[1] + '！'; }],
    [/^Hello, (.+)!$/, function(m) { return '你好，' + m[1] + '！'; }],
    [/^Hey (.+)!$/, function(m) { return '你好，' + m[1] + '！'; }],
    [/^Send feedback as (.+)$/, function(m) { return '以 ' + m[1] + ' 身份发送反馈'; }],
    [/^(\d+) active conversations?$/, function(m) { return m[1] + ' 个活跃对话'; }],
    [/^(\d+) archived conversations?$/, function(m) { return m[1] + ' 个已归档对话'; }],
    [/^(\d+) comments?$/, function(m) { return m[1] + ' 条批注'; }],
    [/^Comment \((\d+)\)$/, function(m) { return '批注 (' + m[1] + ')'; }],
    [/^(\d+) hidden hosts?$/, function(m) { return m[1] + ' 个隐藏主机'; }],
    [/^(\d+) MCP servers? failed to start$/, function(m) { return m[1] + ' 个 MCP 服务器启动失败'; }],
    [/^Add shortcut for (.+)$/, function(m) { return '为「' + lookupWord(m[1]) + '」添加快捷键'; }],
    [/^Remove shortcut (.+) for (.+)$/, function(m) { return '移除「' + lookupWord(m[2]) + '」的快捷键 ' + m[1]; }],
    [/^Shortcut (.+) for (.+)$/, function(m) { return '「' + lookupWord(m[2]) + '」的快捷键 ' + m[1]; }],
    [/^Agent permissions preset selector, current: (.+)$/, function(m) { return '智能体权限预设选择器，当前：' + lookupWord(m[1]); }],
    [/^Agent permissions preset: ([^,]+), (.+)$/, function(m) { return '智能体权限预设：' + lookupWord(m[1]) + '，' + lookupWord(m[2]); }],
    [/^Select model, current: (.+?)\. Applies to \/btw and messages sent after this turn$/, function(m) { return '选择模型，当前：' + m[1] + '（适用于 /btw 及本轮之后发送的消息）'; }],
    [/^Select model, current: (.+)$/, function(m) { return '选择模型，当前：' + m[1]; }],
    [/^Select project, current: (.+)$/, function(m) { return '选择项目，当前：' + lookupWord(m[1]); }],
    [/^Where the agent runs, current: (.+)$/, function(m) { return '智能体运行位置，当前：' + lookupWord(m[1]); }],
    [/^Branch, current: (.+)$/, function(m) { return '分支，当前：' + m[1]; }],
    [/^Conversation: (.+)$/, function(m) { return '对话：' + m[1]; }],
    [/^Project: (.+)$/, function(m) { return '项目：' + m[1]; }],
    [/^(\d+) Drafts?$/, function(m) { return m[1] + ' 份草稿'; }],
    [/^Resume (\d+) comment drafts?$/, function(m) { return '继续编辑 ' + m[1] + ' 条批注草稿'; }],
    [/^Start Best-of-(\d+)$/, function(m) { return '开始 Best-of-' + m[1]; }],
    [/^Compare responses from (\d+) models side-by-side to find the best result\.$/, function(m) { return '并排对比 ' + m[1] + ' 个模型的回复，选出最佳结果。'; }],
    // 2.37+ 工具执行状态、对话/分组/市场动态文案
    [/^Waiting for command completion \(up to (\d+) seconds?\)$/, function(m) { return '等待命令执行完成（最多 ' + m[1] + ' 秒）'; }],
    [/^Model unavailable, retrying in (\d+)s(.*)$/, function(m) { return '模型暂不可用，' + m[1] + ' 秒后重试' + m[2]; }],
    [/^Model unavailable, retrying(.*)$/, function(m) { return '模型暂不可用，正在重试' + m[1]; }],
    [/^Retrying transcription \(attempt (\d+)\)…$/, function(m) { return '正在重试转录（第 ' + m[1] + ' 次）…'; }],
    [/^Retrying transcription \(attempt (\d+)\)\.\.\.$/, function(m) { return '正在重试转录（第 ' + m[1] + ' 次）…'; }],
    [/^Requesting permission to (.+)$/, function(m) { return '请求权限：' + m[1]; }],
    [/^Wants to run: (.+)$/, function(m) { return '请求运行：' + m[1]; }],
    [/^Typing '(.+)' in Browser$/, function(m) { return "正在浏览器中输入 '" + m[1] + "'"; }],
    [/^Typed '(.+)' in Browser$/, function(m) { return "已在浏览器中输入 '" + m[1] + "'"; }],
    [/^Generating with (.+) \ud83c\udf4c$/, function(m) { return '正在使用 ' + m[1] + ' 生成 🍌'; }],
    [/^Generated with (.+) \ud83c\udf4c$/, function(m) { return '已使用 ' + m[1] + ' 生成 🍌'; }],
    [/^Generate with (.+) \ud83c\udf4c$/, function(m) { return '使用 ' + m[1] + ' 生成 🍌'; }],
    [/^Used MCP tool: (.+)$/, function(m) { return '已使用 MCP 工具：' + m[1]; }],
    [/^Used tool: (.+)$/, function(m) { return '已使用工具：' + m[1]; }],
    [/^Ran command: `(.+)`$/, function(m) { return '已运行命令：`' + m[1] + '`'; }],
    [/^Editing (?!.*\.(?:\s|$))([^\n]{1,80})$/, function(m) { return '正在编辑 ' + m[1]; }],
    [/^Reading (?!.*\.(?:\s|$))([^\n]{1,80})$/, function(m) { return '正在读取 ' + m[1]; }],
    [/^Listing (?!.*\.(?:\s|$))([^\n]{1,80})$/, function(m) { return '正在列出 ' + m[1]; }],
    [/^Explored (?!.*\.(?:\s|$))([^\n]{1,80})$/, function(m) { return '已探索 ' + m[1]; }],
    [/^Task "([^"]+)"$/, function(m) { return '任务「' + m[1] + '」'; }],
    [/^Creating (.+)…$/, function(m) { return '正在创建 ' + m[1] + '…'; }],
    [/^Creating (.+)\.\.\.$/, function(m) { return '正在创建 ' + m[1] + '…'; }],
    [/^Move to Group: (.+)$/, function(m) { return '移动到分组：' + m[1]; }],
    [/^Move to (?!.*\.(?:\s|$))([^\n]{1,64})$/, function(m) { return '移动到 ' + m[1]; }],
    [/^Remove from (?!.*\.(?:\s|$))([^\n]{1,64})$/, function(m) { return '从 ' + m[1] + ' 移除'; }],
    [/^Forked from (.+)$/, function(m) { return '分叉自 ' + m[1]; }],
    [/^Pin Entire (.+)$/, function(m) { return '置顶整个 ' + lookupWord(m[1]); }],
    [/^Search for "(.+)" in the Marketplace$/, function(m) { return '在插件市场中搜索「' + m[1] + '」'; }],
    [/^No plugins found for "(.+)"\.$/, function(m) { return '未找到与「' + m[1] + '」相关的插件。'; }],
    [/^No apps found for "(.+)"\.$/, function(m) { return '未找到与「' + m[1] + '」相关的应用。'; }],
    [/^No MCP servers found for "(.+)"$/, function(m) { return '未找到与「' + m[1] + '」相关的 MCP 服务器'; }],
    [/^No connectors match [“"](.+)[”"]$/, function(m) { return '没有匹配「' + m[1] + '」的连接器'; }],
    [/^Plugins in (.+)$/, function(m) { return lookupWord(m[1]) + ' 中的插件'; }],
    [/^See more in (.+)$/, function(m) { return '在「' + lookupWord(m[1]) + '」中查看更多'; }],
    [/^See less in (.+)$/, function(m) { return '在「' + lookupWord(m[1]) + '」中收起'; }],
    [/^Adding (?!.*\.(?:\s|$))([^\n]{1,64})$/, function(m) { return '正在添加 ' + m[1]; }],
    [/^Add & apply (.+)$/, function(m) { return '添加并应用 ' + m[1]; }],
    [/^Enabling (?!.*\.(?:\s|$))([^\n]{1,64})$/, function(m) { return '正在启用 ' + m[1]; }],
    [/^Enable & apply (.+)$/, function(m) { return '启用并应用 ' + m[1]; }],
    [/^Applied (?!.*\.(?:\s|$))([^\n]{1,64})$/, function(m) { return '已应用 ' + m[1]; }],
    [/^Unfold lines (\d+)-(\d+)$/, function(m) { return '展开第 ' + m[1] + '-' + m[2] + ' 行'; }],
    [/^Fold lines (\d+)-(\d+)$/, function(m) { return '折叠第 ' + m[1] + '-' + m[2] + ' 行'; }],
    [/^Showing first (\d+) references$/, function(m) { return '显示前 ' + m[1] + ' 个引用'; }],
    [/^Showing latest (\d+) browser steps$/, function(m) { return '显示最近 ' + m[1] + ' 个浏览器步骤'; }],
    [/^Turn: (\d+)\/(\d+)$/, function(m) { return '本轮：' + m[1] + '/' + m[2]; }],
    [/^Tot: (\d+)\/(\d+)$/, function(m) { return '总计：' + m[1] + '/' + m[2]; }],
    [/^Cost summary: (.+)$/, function(m) { return '费用摘要：' + m[1]; }],
    [/^Minimum length is (\d+)$/, function(m) { return '最小长度为 ' + m[1]; }],
    [/^Maximum length is (\d+)$/, function(m) { return '最大长度为 ' + m[1]; }],
    [/^Minimum value is (\d+)$/, function(m) { return '最小值为 ' + m[1]; }],
    [/^Maximum value is (\d+)$/, function(m) { return '最大值为 ' + m[1]; }],
    [/^Select at least (\d+) items?$/, function(m) { return '请至少选择 ' + m[1] + ' 项'; }],
    [/^Select at most (\d+) items?$/, function(m) { return '最多只能选择 ' + m[1] + ' 项'; }],
    [/^Failed to save settings: (.+)$/, function(m) { return '保存设置失败：' + m[1]; }],
    [/^Failed to save project settings: (.+)$/, function(m) { return '保存项目设置失败：' + m[1]; }],
    [/^Failed to load instances: (.+)$/, function(m) { return '加载实例失败：' + m[1]; }],
    [/^Account this MCP server uses: (.+)$/, function(m) { return '此 MCP 服务器使用的账号：' + m[1]; }],
    [/^This ([^\s]+) overrides your global permission settings\.$/, function(m) { return '此' + lookupWord(m[1]) + '覆盖了你的全局权限设置。'; }],
    // 2.38+ 新增动态文案（子智能体、消息排队、浏览器下载、Chrome 导入、导航与文件限制）
    [/^Go to turn (\d+) of (\d+)$/, function(m) { return '跳转到第 ' + m[1] + ' / ' + m[2] + ' 轮'; }],
    [/^Turn (\d+)$/, function(m) { return '第 ' + m[1] + ' 轮'; }],
    [/^Step (\d+) of (\d+)$/, function(m) { return '第 ' + m[1] + ' / ' + m[2] + ' 步'; }],
    [/^Downloads, (\d+)% complete$/, function(m) { return '下载中，已完成 ' + m[1] + '%'; }],
    [/^Message queued\. (\d+) messages? in queue\.$/, function(m) { return '消息已排队，队列中共有 ' + m[1] + ' 条消息。'; }],
    [/^Marked (\d+) conversations? as read$/, function(m) { return '已将 ' + m[1] + ' 个对话标记为已读'; }],
    [/^Sort and filter conversations \((\d+) active\)$/, function(m) { return '排序和筛选对话（已启用 ' + m[1] + ' 项）'; }],
    [/^Show (\d+) more subagents?$/, function(m) { return '显示更多 ' + m[1] + ' 个子智能体'; }],
    [/^Open Subagent: (.+)$/, function(m) { return '打开子智能体：' + m[1]; }],
    [/^Invoked subagent: (.+)$/, function(m) { return '已调用子智能体：' + m[1]; }],
    [/^Agent finished: (.+)$/, function(m) { return '智能体已完成：' + m[1]; }],
    [/^Remove context from (.+)$/, function(m) { return '移除上下文：' + m[1]; }],
    [/^Zoom (\d+)%, reset to fit$/, function(m) { return '缩放 ' + m[1] + '%，重置为适应窗口'; }],
    [/^The browser blocked the download of (.+)$/, function(m) { return '浏览器已拦截 ' + m[1] + ' 的下载'; }],
    [/^No cookies found for (.+) in Chrome\.$/, function(m) { return '未在 Chrome 中找到 ' + m[1] + ' 的 Cookie。'; }],
    [/^Could not import cookies for (.+)\.$/, function(m) { return '无法导入 ' + m[1] + ' 的 Cookie。'; }],
    [/^Nothing is running on port (\d+)$/, function(m) { return '端口 ' + m[1] + ' 上没有运行中的服务'; }],
    [/^Waiting for (\d+) timers?$/, function(m) { return '等待 ' + m[1] + ' 个定时器'; }],
    [/^(\d+) agents? working quietly in the background\. Anything that needs your input will show up here\.$/, function(m) { return m[1] + ' 个智能体正在后台静默运行，需要你输入时将在此显示。'; }],
    [/^(\d+) Files? With Changes$/, function(m) { return m[1] + ' 个已更改文件'; }],
    [/^Hey (.+), what should we build today\?$/, function(m) { return '你好 ' + m[1] + '，今天我们来构建些什么？'; }],
    [/^You have (\d+) conversations? in progress\. Updating will cancel them and you'll need to manually restart them\.$/, function(m) { return '当前有 ' + m[1] + ' 个对话正在进行中。更新将取消这些对话，之后需手动重启。'; }],
    [/^File "([^"]+)" exceeds the 256 KiB per-file limit\.$/, function(m) { return '文件「' + m[1] + '」超过单文件 256 KiB 上限。'; }],
    [/^Folder "([^"]+)" exceeds the 100-file limit\.$/, function(m) { return '文件夹「' + m[1] + '」超过 100 个文件上限。'; }],
    [/^Folder "([^"]+)" must contain a SKILL\.md file at its root\.$/, function(m) { return '文件夹「' + m[1] + '」根目录必须包含 SKILL.md 文件。'; }],
    [/^Reset (.+) to default$/, function(m) { return '将 ' + lookupWord(m[1]) + ' 重置为默认'; }],
    [/^Today (\d+:\d+(?:\s*[AP]M)?)$/, function(m) { return '今天 ' + m[1]; }],
    [/^Yesterday (\d+:\d+(?:\s*[AP]M)?)$/, function(m) { return '昨天 ' + m[1]; }],
    [/^Last used (.+)$/, function(m) { return '上次使用：' + translateDuration(m[1]); }],
    [/^Saved Gemini API key ending in (.+)$/, function(m) { return '已保存尾号为 ' + m[1] + ' 的 Gemini API 密钥'; }],
    [/^Changes take effect after restarting (.+)\.$/, function(m) { return '重启 ' + m[1] + ' 后更改生效。'; }],
    [/^Configure what the agent can do in local and (.+) conversations\.$/, function(m) { return '配置智能体在本地和' + lookupWord(m[1]) + '对话中可执行的操作。'; }],
    [/^Controls permissions for (.+) conversations\.$/, function(m) { return '控制' + lookupWord(m[1]) + '对话的权限。'; }],
    [/^Configure global network secrets and environment variables for your (.+) environments\.$/, function(m) { return '为你的' + lookupWord(m[1]) + '环境配置全局网络密钥和环境变量。'; }],
    [/^Configure global network secrets for your (.+) environments\.$/, function(m) { return '为你的' + lookupWord(m[1]) + '环境配置全局网络密钥。'; }],
    [/^Delete all (.+) data$/, function(m) { return '删除所有' + lookupWord(m[1]) + '数据'; }],
    [/^Delete All (.+) Data\?$/, function(m) { return '删除所有' + lookupWord(m[1]) + '数据？'; }],
    [/^Permanently delete your (.+) conversations, projects, scheduled tasks, connected plugins and settings\. Data in the desktop app and your Google account are not affected\.$/, function(m) { return '永久删除你的' + lookupWord(m[1]) + '对话、项目、定时任务、已连接插件和设置。桌面应用和你的 Google 账号中的数据不受影响。'; }],
    // @ / 菜单里的长描述前缀匹配（避免尾部变化导致失配）
    [/^Install or enable the Google Drive plugin in Customizations to search files with @drive:/, function() { return '在自定义中安装或启用 Google Drive 插件，即可通过 @drive: 搜索文件或粘贴链接。'; }],
    [/^\(Preview & Quota Heavy\) Run a swarm: several agents working in parallel on one task/, function() { return '（预览版·较耗配额）启动蜂群协作：多个智能体在各自工作区中并行处理同一任务。'; }],
    [/^Run a swarm: several agents working in parallel on one task/, function() { return '启动蜂群协作：多个智能体在各自工作区中并行处理同一任务。'; }],
    [/^Interactive guide to design and create a scheduled background automation\./, function() { return '交互式引导设计并创建后台定时自动化任务。'; }],
    // 相对时间（精确单位优先）
    [/^(\d+)s ago$/, function(m) { return m[1] + '秒前'; }],
    [/^(\d+)m ago$/, function(m) { return m[1] + '分钟前'; }],
    [/^(\d+)h ago$/, function(m) { return m[1] + '小时前'; }],
    [/^(\d+)d ago$/, function(m) { return m[1] + '天前'; }],
    [/^(\d+)w ago$/, function(m) { return m[1] + '周前'; }],
    [/^(\d+)mo ago$/, function(m) { return m[1] + '个月前'; }],
    [/^(\d+)mo$/, function(m) { return m[1] + '个月'; }],
  ];

  // 按首字符对 PATTERNS 建立轻量索引桶，避免未命中文本线性扫描全部 ~165 条正则
  var patternBuckets = {};
  var patternDigit = [];
  var patternAny = [];
  (function buildPatternIndex() {
    for (var i = 0; i < PATTERNS.length; i++) {
      var item = PATTERNS[i];
      var src = item[0].source;
      var mAlpha = src.match(/^\^([A-Za-z])(?![?*+|])/);
      if (mAlpha) {
        var ch = mAlpha[1];
        if (!patternBuckets[ch]) patternBuckets[ch] = [];
        patternBuckets[ch].push(item);
      } else if (/^\^\((?:\\d|\[\\d)/.test(src)) {
        patternDigit.push(item);
      } else {
        patternAny.push(item);
      }
    }
  })();

  // 仅在侧边栏 / 导航区 / time 标签中生效的极简相对时间（避免误伤正文中的 "3m"、"2h" 等）
  var COMPACT_TIME_RE = /^(\d+)([smhdwy])$/;
  var COMPACT_TIME_UNITS = { s: '秒', m: '分钟', h: '小时', d: '天', w: '周', y: '年' };
  var UNICODE_SPACE_RE = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/;
  var UNICODE_SPACE_G_RE = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g;

  function isSidebarOrTimeEl(el) {
    if (!el) return false;
    if (el.tagName === 'TIME') return true;
    try {
      if (el.closest && el.closest('aside, nav, [class*="sidebar"], [data-sidebar]')) return true;
      // 左侧 280px 内的窄文本标签（如侧边栏对话时间列）
      if (el.tagName === 'SPAN' && el.getBoundingClientRect) {
        var r = el.getBoundingClientRect();
        if (r.width > 0 && r.width < 60 && r.left > 0 && r.right < 320) return true;
      }
    } catch (e) {}
    return false;
  }

  function tryCompactTime(text, parentEl) {
    // 关键：必须先匹配极简时长格式再检测元素位置，避免对页面 99% 的普通 <span> 触发 getBoundingClientRect() 强制同步回流
    var trimmed = String(text).trim();
    if (trimmed.length < 2 || trimmed.length > 5) return null;
    var m = trimmed.match(COMPACT_TIME_RE);
    if (!m) return null;
    if (!isSidebarOrTimeEl(parentEl)) return null;
    return text.replace(trimmed, m[1] + COMPACT_TIME_UNITS[m[2]]);
  }

  function tryPatternMatch(text) {
    var ch = text.charAt(0);
    var list = (ch >= '0' && ch <= '9') ? patternDigit : patternBuckets[ch];
    if (list) {
      for (var i = 0; i < list.length; i++) {
        var m = text.match(list[i][0]);
        if (m) return list[i][1](m);
      }
    }
    for (var j = 0; j < patternAny.length; j++) {
      var m2 = text.match(patternAny[j][0]);
      if (m2) return patternAny[j][1](m2);
    }
    return null;
  }

  function tryTranslate(text) {
    if (!text) return null;
    var raw = String(text);
    // 快路径：纯中文、数字或符号直接跳过，避免无意义的 Unicode 空白正则替换与字符串分配
    if (!/[a-zA-Z]/.test(raw)) return null;
    // 关键：把不换行空格(U+00A0/U+202F/U+2007)与其它 Unicode 空白统一成普通空格。
    // Antigravity 的不少设置标签用的是 U+00A0（如 "Queued Messages"、"Prevent Sleep"），
    // 不归一化就会导致词典键匹配不上——原版 observer.js 在这里全军覆没。
    var normalized = UNICODE_SPACE_RE.test(raw) ? raw.replace(UNICODE_SPACE_G_RE, ' ') : raw;
    var trimmed = normalized.trim();
    if (!trimmed || trimmed.length < 2) return null;

    // 1) 精确命中（与原版行为一致，只是先做了空白归一化）
    if (Object.prototype.hasOwnProperty.call(dict, trimmed)) {
      return normalized.replace(trimmed, dict[trimmed]);
    }
    // 1.2) 大小写不敏感精确兜底（如 "Voice mode" 命中 "Voice Mode"）
    // 关键保护：纯小写单词（如斜杠命令名 compact / browser / plan）绝不走大小写兜底，
    // 防止 /compact、/browser、/plan 等命令名被误翻成中文。
    if ((trimmed.length >= 4 || trimmed.indexOf(' ') !== -1) && !/^[a-z0-9_-]+$/.test(trimmed)) {
      var lower = trimmed.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(dictLower, lower)) {
        return normalized.replace(trimmed, dictLower[lower]);
      }
    }
    // 前置长度与代码/数据拦截：避免长段英文正文或代码路径进入正则与短语切分
    if (trimmed.length > 240) return null;
    if (looksLikeCode(trimmed) || looksLikeData(trimmed)) return null;
    // 1.5) 正则模式匹配：处理含动态数字/时间的 UI 文本
    var patternResult = tryPatternMatch(trimmed);
    if (patternResult !== null) {
      return normalized.replace(trimmed, patternResult);
    }
    // 2) 短语切分兜底（原版在这里直接放弃）
    if (trimmed.length > 120) return null;          // 长句几乎不可能是 UI 文案
    return translatePhrase(normalized);
  }

  // ====== 状态 ======
  var textSeen = HAS_WEAKSET ? new WeakSet() : null;     // 已处理过的文本节点
  var textOrigin = HAS_WEAKMAP ? new WeakMap() : null;   // 节点 → 我方写入的译文
  var attrOrigin = HAS_WEAKMAP ? new WeakMap() : null;   // 元素 → {属性名: 我方写入值}
  var touchedText = 0, touchedAttr = 0, cjkFixed = 0, restored = 0;
  // 原文登记表：用于「关掉翻译时还原英文」。WeakMap 无法遍历，故用 Map。
  var textOrigins = (typeof Map === 'function') ? new Map() : null;
  var attrOrigins = (typeof Map === 'function') ? new Map() : null;

  // ====== 跨文本节点整句修复（如 React 拆分的 "No " + "automations" + " yet"）======
  var INLINE_CONTAINER_TAGS = { P: 1, DIV: 1, SPAN: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, LABEL: 1, LI: 1 };
  function tryTranslateSplitContainer(el) {
    if (!el || el.nodeType !== 1 || !INLINE_CONTAINER_TAGS[el.tagName]) return false;
    if (isSkippableParent(el)) return false;
    // 保护模型选择器内部多节点（模型名 + 思考档位），避免干扰 React diff 更新
    try { if (el.closest && el.closest('[data-testid="model-selector-trigger"]')) return false; } catch (e) {}
    var children = el.childNodes;
    if (!children || children.length < 2 || children.length > 6) return false;
    // 只处理全部由纯文本节点或注释节点组成的容器（不破坏包含按钮/图标/链接的子元素）
    var textNodes = [];
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (c.nodeType === 3) textNodes.push(c);
      else if (c.nodeType !== 8) return false;
    }
    if (textNodes.length < 2) return false;
    var combined = '';
    var origList = [];
    for (var j = 0; j < textNodes.length; j++) {
      var tn0 = textNodes[j];
      var curPart = tn0.textContent || '';
      // 若其中个别文本节点先前已被单独翻成中文，拼接前还原其首次登记的英文原文，避免中英混杂失配
      if (textOrigin && textOrigin.get(tn0) === curPart && textOrigins && textOrigins.has(tn0)) {
        curPart = textOrigins.get(tn0);
      }
      origList.push(curPart);
      combined += curPart;
    }
    var trimmed = combined.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!trimmed || trimmed.length > 180 || !/[A-Za-z]{2,}/.test(trimmed)) return false;

    var res = null;
    if (Object.prototype.hasOwnProperty.call(dict, trimmed)) res = dict[trimmed];
    else if (Object.prototype.hasOwnProperty.call(dictLower, trimmed.toLowerCase())) res = dictLower[trimmed.toLowerCase()];
    else res = tryPatternMatch(trimmed);

    if (res === null || res === trimmed) return false;
    for (var k = 0; k < textNodes.length; k++) {
      var tn = textNodes[k];
      if (textOrigins) textOrigins.set(tn, origList[k]);
      tn.textContent = (k === 0) ? res : '';
      if (textOrigin) textOrigin.set(tn, tn.textContent);
      if (textSeen) textSeen.add(tn);
    }
    touchedText++;
    return true;
  }

  // 特殊语境修正：
  // 1) 模型列表等处的 "New" 徽章（非 "+ New" 新建按钮）应显示为 "新" 而非 "新建"
  // 2) 原生上下文面板（context-usage-panel）内的 "Free" 应译为 "剩余"，避免污染套餐页 "Free"
  function fixContextualLabel(cur, trimmedCur, result, parent) {
    if (!parent) return result;
    if (trimmedCur === 'Free' && result === null) {
      try {
        if (parent.closest && parent.closest('[data-testid="context-usage-panel"]')) {
          return cur.replace('Free', '剩余');
        }
      } catch (e) {}
      return result;
    }
    if (trimmedCur !== 'New' || result !== '新建') return result;
    var pText = (parent.textContent || '').trim();
    if (pText.indexOf('+') !== -1) return result;
    var gp = parent.parentElement;
    if (gp && gp.textContent && gp.textContent.indexOf('+') !== -1) return result;
    var inMenu = !!(parent.closest && parent.closest('[role="menuitem"], [role="option"], [role="listbox"], [role="menu"]'));
    var hasInfoBadge = !!(gp && gp.querySelector && gp.querySelector('svg'));
    var rowEl = parent.closest ? parent.closest('button, li, [role="menuitem"], [role="option"]') : null;
    var isBadgeInRow = !!(rowEl && (rowEl.textContent || '').trim().length > 8);
    if ((inMenu || hasInfoBadge || isBadgeInRow) && parent.tagName !== 'BUTTON') {
      return cur.replace('New', '新');
    }
    return result;
  }

  // ====== 文本节点 ======
  function processTextNode(node) {
    if (!node || node.nodeType !== 3) return;
    var cur = node.textContent || '';

    // 我方写入过，且当前值仍是我方写入值 → 是我们自己造成的变更，跳过
    if (textOrigin) {
      var mine = textOrigin.get(node);
      if (mine !== undefined && mine === cur) return;
    } else if (textSeen && textSeen.has(node)) {
      return;
    }

    if (!/[a-zA-Z]/.test(cur)) {
      if (textOrigins && textOrigins.has(node)) textOrigins.delete(node);
      if (textOrigin) textOrigin.set(node, cur);
      if (textSeen) textSeen.add(node);
      else node[MARK] = true;
      return;
    }

    var parent = node.parentElement;
    if (isSkippableParent(parent)) {
      if (textSeen) textSeen.add(node);
      return;
    }

    // 优先尝试跨节点整句匹配（防止 "No " + "automations" + " yet" 被拆翻）
    if (parent && parent.childNodes && parent.childNodes.length > 1) {
      if (tryTranslateSplitContainer(parent)) return;
    }

    // 极短高歧义词保护：若包含相邻拆句节点或带前后空格，严禁单独翻译（防 "No " → "否 "）
    var trimmedCur = cur.trim();
    if (AMBIGUOUS_SHORT[trimmedCur]) {
      var hasSiblingText = parent && parent.childNodes && parent.childNodes.length > 1;
      if (hasSiblingText || cur !== trimmedCur) {
        if (textOrigins && textOrigins.has(node)) textOrigins.delete(node);
        if (textOrigin) textOrigin.set(node, cur);
        if (textSeen) textSeen.add(node);
        return;
      }
    }

    var result = tryTranslate(cur);
    if (result === null) result = tryCompactTime(cur, parent);
    result = fixContextualLabel(cur, trimmedCur, result, parent);
    if (result !== null && result !== cur) {
      if (textOrigins) textOrigins.set(node, cur);   // 始终记录当前译文对应的最新英文原文，防 React 复用节点还原出过时文本
      node.textContent = result;
      touchedText++;
      if (textOrigin) textOrigin.set(node, result);
    } else {
      if (textOrigins && textOrigins.has(node)) textOrigins.delete(node);
      if (textOrigin) textOrigin.set(node, cur);     // 记住原值，避免同一个未命中串被反复尝试
    }
    if (textSeen) textSeen.add(node);
    else node[MARK] = true;
  }

  // ====== 元素属性 ======
  function processElementAttrs(el) {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    // 快路径：绝大多数元素不带可翻译属性，先检测属性值再做 closest() 祖先回溯，避免全页空转
    var hits = null;
    var store = attrOrigin ? attrOrigin.get(el) : null;
    for (var i = 0; i < TR_ATTRS.length; i++) {
      var name = TR_ATTRS[i];
      var val = el.getAttribute(name);
      if (!val) continue;
      var trimmed = val.trim();
      if (trimmed.length < 2) continue;
      if (store && store[name] === trimmed) continue;   // 我方写入或已缓存未命中 → 跳过
      if (!hits) hits = [];
      hits.push([name, val, trimmed]);
    }
    if (!hits) return;
    if (isPrunableElement(el)) return;
    try {
      if (el.closest && el.closest(PRUNE_ANCESTOR_SEL)) return;
    } catch (e) {}
    for (var j = 0; j < hits.length; j++) {
      var item = hits[j];
      var attrName = item[0], rawVal = item[1], trimVal = item[2];
      var next = tryTranslate(rawVal);
      if (next !== null) next = next.trim();

      if (next === null || next === trimVal) {
        if (attrOrigin) {
          if (!store) { store = {}; attrOrigin.set(el, store); }
          store[attrName] = trimVal;
        }
        if (attrOrigins) {
          var amOld = attrOrigins.get(el);
          if (amOld && (attrName in amOld)) delete amOld[attrName];
        }
        continue;
      }
      if (attrOrigin) {
        if (!store) { store = {}; attrOrigin.set(el, store); }
        store[attrName] = next;
      }
      if (attrOrigins) {
        var am = attrOrigins.get(el);
        if (!am) { am = {}; attrOrigins.set(el, am); }
        am[attrName] = rawVal;   // 始终记录当前译文对应的最新英文原文，避免 React 复用节点时残留过时状态
      }
      el.setAttribute(attrName, next);
      touchedAttr++;
    }
  }

  // ====== 剪枝遍历器：整棵跳过代码块、SVG 与小组件，减少遍历开销并杜绝代码 token 误翻 ======
  var PRUNE_NODE_FILTER = {
    acceptNode: function(node) {
      if (node.nodeType === 1 && isPrunableElement(node)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  };
  function createPrunedWalker(root) {
    return document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      PRUNE_NODE_FILTER,
      false
    );
  }

  // ====== 遍历 ======
  function walkAndTranslate(root, deadline) {
    if (!root) return;
    if (root.nodeType === 3) { processTextNode(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 11) return;
    if (root.nodeType === 1 && isPrunableElement(root)) return;

    if (root.nodeType === 1) processElementAttrs(root);

    var walker = createPrunedWalker(root);
    var n, scanned = 0;
    while ((n = walker.nextNode())) {
      if (window.__agy_zh_enabled === false) return;
      if (++scanned > CFG.maxScanNodes) break;
      if (deadline && (scanned & 255) === 0 && Date.now() > deadline) break;
      if (n.nodeType === 3) processTextNode(n);
      else processElementAttrs(n);
    }
  }

  // ====== 批量队列：O(1) 游标队列 + 可中断续扫 + rAF 优先调度（绝不丢弃超预算子树）======
  var pending = [];
  var pendingHead = 0;
  var pendingMap = (typeof Map === 'function') ? new Map() : null;
  var scheduled = false;

  function advancePending(task) {
    if (pendingMap && task && pendingMap.get(task.node) === task) {
      pendingMap.delete(task.node);
    }
    pendingHead++;
    if (pendingHead >= pending.length) {
      pending = [];
      pendingHead = 0;
    } else if (pendingHead >= 128 && pendingHead * 2 >= pending.length) {
      pending = pending.slice(pendingHead);
      pendingHead = 0;
    }
  }

  function flush() {
    scheduled = false;
    if (window.__agy_zh_enabled === false) return;
    var deadline = Date.now() + CFG.budgetMs;
    while (pendingHead < pending.length) {
      if (window.__agy_zh_enabled === false) return;
      var task = pending[pendingHead];
      var node = task.node;
      if (!node || node.isConnected === false) {
        advancePending(task);
        continue;
      }
      if (node.nodeType === 3) {
        processTextNode(node);
        advancePending(task);
        continue;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) {
        advancePending(task);
        continue;
      }
      if (node.nodeType === 1) {
        var skipSub = isPrunableElement(node);
        if (!skipSub && node.closest) {
          try { if (node.closest(PRUNE_ANCESTOR_SEL)) skipSub = true; } catch (e) {}
        }
        if (skipSub) {
          advancePending(task);
          continue;
        }
      }
      if (!task.walker) {
        if (node.nodeType === 1) processElementAttrs(node);
        task.walker = createPrunedWalker(node);
        // 开始遍历后立即解除挂载锁，确保后续异步追加到该容器内的子组件可正常入队
        if (pendingMap && pendingMap.get(node) === task) pendingMap.delete(node);
      }
      var n, hitBudget = false;
      while ((n = task.walker.nextNode())) {
        if (window.__agy_zh_enabled === false) return;
        if (n.nodeType === 3) processTextNode(n);
        else processElementAttrs(n);
        if ((++task.scanned & 127) === 0 && Date.now() > deadline) {
          hitBudget = true;
          break;
        }
        if (task.scanned >= CFG.maxScanNodes * 4) break;
      }
      if (hitBudget) {
        // 保留当前 walker 游标在队头，下一帧无缝续扫，彻底消除切面板/开弹窗半截未翻
        schedule();
        syncStats();
        return;
      }
      advancePending(task);
      if (Date.now() > deadline && pendingHead < pending.length) {
        schedule();
        syncStats();
        return;
      }
    }
    syncStats();
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    if (!document.hidden && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(flush);
      return;
    }
    if (typeof setTimeout === 'function') {
      setTimeout(flush, 16);
      return;
    }
    flush();
  }
  function enqueue(node) {
    if (!node) return;
    if (pendingMap) {
      if (pendingMap.has(node)) return;
      if (node.parentNode && pendingMap.has(node.parentNode)) return;
    }
    var task = { node: node, walker: null, scanned: 0 };
    if (pendingMap) pendingMap.set(node, task);
    pending.push(task);
    schedule();
  }

  // ====== 统计（供外部审计，原地更新单实例对象避免高频 GC）======
  var statsObj = {
    engine: 'observer_plus',
    version: ENGINE_VERSION,
    dictSig: DICT_SIG,
    cjkSpacingFixed: 0,
    textRestored: 0,
    dictSize: dictCount,
    textNodesTranslated: 0,
    attrsTranslated: 0,
    pending: 0,
    enabled: true,
    watchingAttributes: true,
    strict: !CFG.allowPartialPhrases,
    hud: true
  };
  function syncStats() {
    statsObj.cjkSpacingFixed = cjkFixed;
    statsObj.textRestored = restored;
    statsObj.textNodesTranslated = touchedText;
    statsObj.attrsTranslated = touchedAttr;
    statsObj.pending = pending.length - pendingHead;
    statsObj.enabled = window.__agy_zh_enabled !== false;
    window.__agy_zh_stats = statsObj;
  }

  // ====== 上下文窗口与 Token 生成速度 HUD（内嵌到「选择模型」按钮旁，Shadow DOM 隔离）======
  var hudHost = null;
  var hudShadow = null;
  var hudWrap = null;
  var hudEls = null;
  var hudPayload = null;
  var hudActiveConvId = null;
  var hudLastRouteId = undefined;
  var hudExpanded = false;
  var hudCapOverride = 0; // 0 = 自动
  var hudStyle = 'full';  // 'full' = 完整（上下文+速度） | 'speed' = 仅速度（与 2.38+ 原生上下文指示器互补）
  var hudEnabled = INIT_HUD;
  var hudThemeObserver = null;
  var cachedDarkTheme = null;
  var hudStreamTimer = null;
  var hudRemountTimer = null;
  var hudStateCheckTimer = null;
  var hudResizeRaf = 0;
  var hudResizeHandler = null;
  var hudResizeObserver = null;
  var hudObservedRow = null;
  var hudAvailWidth = 999;
  var lastHudRenderKey = '';
  var lastPopRenderKey = '';
  var hudDocClickHandler = null;
  var hudKeyHandler = null;
  var hudVisHandler = null;
  var hudAnchorBtn = null;
  var isRestoring = false;
  var domDirty = true;
  var lastPruneAt = 0;
  var pruneWatermark = 2000;
  var rescanWalker = null;

  // DOM 流式输出实时测速状态
  var streamEvents = []; // [{t, tok}]
  var streamNodeLens = HAS_WEAKMAP ? new WeakMap() : null;
  var streamActive = false;
  var streamLastTps = null;
  var streamEmaTps = null;
  var streamLastAt = 0;
  var streamWasWorking = false;
  var domWorkCache = { ts: 0, state: 'unknown' };

  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function loadStorage(key, fallback) {
    try {
      var v = window.localStorage ? window.localStorage.getItem(key) : null;
      return v !== null ? v : fallback;
    } catch (e) { return fallback; }
  }
  function saveStorage(key, val) {
    try { if (window.localStorage) window.localStorage.setItem(key, String(val)); } catch (e) {}
  }

  function formatTok(n) {
    if (n === null || n === undefined || isNaN(n)) return '-';
    if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 2) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
    return String(Math.round(n));
  }
  function formatExact(n) {
    if (n === null || n === undefined || isNaN(n)) return '-';
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function detectDarkTheme(force) {
    if (!force && cachedDarkTheme !== null) return cachedDarkTheme;
    var res = true;
    try {
      var root = document.documentElement;
      if (root) {
        var dt = root.getAttribute ? (root.getAttribute('data-theme') || '').toLowerCase() : '';
        if (dt === 'light') { cachedDarkTheme = false; return false; }
        if (dt === 'dark') { cachedDarkTheme = true; return true; }
        if (root.classList) {
          if (root.classList.contains('light')) { cachedDarkTheme = false; return false; }
          if (root.classList.contains('dark')) { cachedDarkTheme = true; return true; }
        }
      }
      if (document.body && window.getComputedStyle) {
        var bg = window.getComputedStyle(document.body).backgroundColor || '';
        var m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (m) {
          var lum = 0.299 * (+m[1]) + 0.587 * (+m[2]) + 0.114 * (+m[3]);
          res = lum < 140;
        }
      }
    } catch (e) {}
    cachedDarkTheme = res;
    return res;
  }

  function estimateTokensFromText(txt) {
    if (!txt) return 0;
    var len = txt.length, cjk = 0;
    for (var i = 0; i < len; i++) {
      var code = txt.charCodeAt(i);
      if (code >= 0x4e00 && code <= 0x9fa5) cjk++;
    }
    var rest = len - cjk;
    return cjk * 0.67 + rest * 0.25;
  }

  var NON_CHAT_STREAM_SEL = '#__agy_metrics_host, aside, nav, [class*="sidebar"], [data-sidebar], [data-sidebar-row-id], [data-sidebar-section-id], .agy-row-actions, [contenteditable="true"], textarea, input, [role="dialog"], [role="menu"], [role="listbox"]';
  function isInMainChatArea(el) {
    if (!el) return false;
    try {
      if (el.id === '__agy_metrics_host' || el.isContentEditable) return false;
      var tag = el.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') return false;
      if (el.closest && el.closest(NON_CHAT_STREAM_SEL)) return false;
    } catch (e) {}
    return true;
  }

  function detectDomWorkingState() {
    var now = Date.now();
    if (now - domWorkCache.ts < 150) return domWorkCache.state;
    var state = 'unknown';
    var hasControlAnchor = false;
    var STOP_RE = /^(Cancel|Stop|Stop generating|Stop execution|Stop this agent|Stopping|Interrupt the agent|取消|停止$|停止生成|停止执行|停止此智能体|正在停止|中断智能体)/i;
    var EXCLUDE_RE = /(Voice|语音|Editing|编辑|Side|侧边)/i;
    try {
      // 1) 最精准信号：Antigravity 输入框右下角运行态的取消/停止按钮（遍历防 SPA 隐藏页遮蔽）
      if (document.querySelectorAll) {
        var cancelBtns = document.querySelectorAll('[data-testid="input-cancel-button"]');
        for (var ci = 0; ci < cancelBtns.length; ci++) {
          if (isVisibleButton(cancelBtns[ci])) {
            state = 'working';
            break;
          }
        }
      }
      // 1.5) 用户在 AI 运行期间往输入框打字时，取消按钮会临时变成发送/排队箭头，
      // 但权限选择按钮会保持 disabled 且 aria-label 提示 "while the agent is running"
      if (state !== 'working' && document.querySelectorAll) {
        var permBtns = document.querySelectorAll('[data-testid="permissions-selector-trigger"]');
        for (var pi = 0; pi < permBtns.length; pi++) {
          var permBtn = permBtns[pi];
          if (!isVisibleButton(permBtn)) continue;
          hasControlAnchor = true;
          var pAria = permBtn.getAttribute('aria-label') || '';
          if (permBtn.disabled || permBtn.getAttribute('aria-disabled') === 'true' || /while the agent is running|智能体运行期间/i.test(pAria)) {
            state = 'working';
            break;
          }
        }
      }
      // 2) 兜底：在当前输入框整栏容器（向上最多 8 层，高度 <= 420px）内匹配取消/停止按钮
      if (state !== 'working' && hudAnchorBtn && hudAnchorBtn.isConnected) {
        var scope = null;
        var box = hudAnchorBtn.parentElement;
        for (var up = 0; up < 8 && box && box.parentElement; up++) {
          if (box.offsetHeight && box.offsetHeight > 420) break;
          scope = box;
          box = box.parentElement;
        }
        var btns = scope && scope.querySelectorAll ? scope.querySelectorAll('button, [role="button"]') : [];
        if (btns.length > 0) hasControlAnchor = true;
        for (var i = 0; i < btns.length; i++) {
          var b = btns[i];
          if (!isVisibleButton(b)) continue;
          var aria = (b.getAttribute && b.getAttribute('aria-label')) || '';
          var title = (b.getAttribute && b.getAttribute('title')) || '';
          var candidates = [aria, title];
          for (var c = 0; c < candidates.length; c++) {
            var s = candidates[c].trim();
            if (!s) continue;
            if (!EXCLUDE_RE.test(s) && STOP_RE.test(s)) {
              state = 'working';
              break;
            }
          }
          if (state === 'working') break;
        }
      }
      if (state !== 'working' && hasControlAnchor) {
        state = 'idle';
      }
    } catch (e) {}
    domWorkCache.ts = now;
    domWorkCache.state = state;
    return state;
  }

  function computeIsWorking(m) {
    // 优先信任前端 DOM 实时状态：明确检测到运行态/空闲态时不再被后端日志兜底窗口反向覆盖
    var domState = detectDomWorkingState();
    if (domState === 'working') return true;
    if (domState === 'idle') return false;
    return !!(m && m.isWorking);
  }

  function recordStreamingMutation(mu) {
    if (!hudHost || !hudEnabled) return;
    // 空闲期彻底跳过流式测速，防止用户打字、滚动列表或打开弹窗误算 tok/s 并唤醒 250ms 定时器
    if (detectDomWorkingState() === 'idle') return;
    var now = Date.now();
    var deltaChars = 0;
    var deltaTok = 0;
    if (mu.type === 'characterData') {
      var tn = mu.target;
      if (!tn || tn.nodeType !== 3) return;
      var cur = tn.textContent || '';
      if (textOrigin && textOrigin.get(tn) === cur) return; // 我方翻译写入
      if (!isInMainChatArea(tn.parentElement)) return;
      var prevLen = streamNodeLens ? (streamNodeLens.get(tn) || 0) : 0;
      if (streamNodeLens) streamNodeLens.set(tn, cur.length);
      var diff = cur.length - prevLen;
      if (diff > 0 && diff < 800) {
        deltaChars = diff;
        deltaTok = estimateTokensFromText(cur.slice(prevLen));
      }
    } else if (mu.type === 'childList' && mu.addedNodes && mu.addedNodes.length) {
      for (var i = 0; i < mu.addedNodes.length; i++) {
        var nd = mu.addedNodes[i];
        if (!nd) continue;
        if (nd.id === '__agy_metrics_host') continue;
        // 跳过复杂大容器，避免在高频流式渲染期拼接整棵子树 textContent
        if (nd.nodeType === 1 && nd.childNodes && nd.childNodes.length > 4) continue;
        var parentEl = nd.nodeType === 1 ? nd : nd.parentElement;
        if (!isInMainChatArea(parentEl)) continue;
        var txt = nd.textContent || '';
        if (txt.length > 0 && txt.length < 800) {
          if (nd.nodeType === 3) {
            var pLen = streamNodeLens ? (streamNodeLens.get(nd) || 0) : 0;
            if (streamNodeLens) streamNodeLens.set(nd, txt.length);
            var df = txt.length - pLen;
            if (df > 0) {
              deltaChars += df;
              deltaTok += estimateTokensFromText(txt.slice(pLen));
            }
          } else {
            deltaChars += txt.length;
            deltaTok += estimateTokensFromText(txt);
          }
        }
      }
    }
    if (deltaChars > 0 && deltaChars < 800 && deltaTok > 0) {
      streamEvents.push({ t: now, tok: deltaTok });
      streamLastAt = now;
      while (streamEvents.length && now - streamEvents[0].t > 2800) streamEvents.shift();
      if (streamEvents.length > 200) streamEvents = streamEvents.slice(-120);
      var recentCount = 0;
      for (var j = streamEvents.length - 1; j >= 0; j--) {
        if (now - streamEvents[j].t <= 1800) recentCount++;
        else break;
      }
      if (recentCount >= 2 && (now - streamEvents[0].t) >= 250) {
        streamActive = true;
      }
      startStreamTimer();
    }
  }

  function getRouteConvId() {
    try {
      var pathname = String(location.pathname || '');
      var m = pathname.match(/\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
      return m ? m[1].toLowerCase() : null;
    } catch (e) {
      return null;
    }
  }

  function inferLimitFromModelText(name) {
    var s = String(name || '').toLowerCase();
    var rules = (MODEL_LIMITS_CFG && MODEL_LIMITS_CFG.rules) || [];
    for (var i = 0; i < rules.length; i++) {
      if (s.indexOf(rules[i][0]) !== -1) return rules[i][1];
    }
    return (MODEL_LIMITS_CFG && MODEL_LIMITS_CFG.defaultLimit) || 1000000;
  }

  function inferAnchorModelInfo() {
    var name = '';
    try {
      if (hudAnchorBtn && hudAnchorBtn.isConnected) {
        name = String(hudAnchorBtn.textContent || '').replace(/\s+/g, ' ').trim();
      }
    } catch (e) {}
    return {
      name: name || '新对话',
      limit: inferLimitFromModelText(name)
    };
  }

  function resetStreamState() {
    streamEvents = [];
    streamActive = false;
    streamLastTps = null;
    streamEmaTps = null;
    streamLastAt = 0;
    streamWasWorking = false;
  }

  function syncRouteChange() {
    var routeId = getRouteConvId();
    if (routeId !== hudLastRouteId) {
      hudLastRouteId = routeId;
      hudActiveConvId = routeId;
      resetStreamState();
      return true;
    }
    return false;
  }

  function startStreamTimer() {
    if (hudStreamTimer || typeof setInterval !== 'function') return;
    hudStreamTimer = setInterval(updateStreamSpeed, 250);
  }

  function stopStreamTimer() {
    if (!hudStreamTimer) return;
    try { clearInterval(hudStreamTimer); } catch (e) {}
    hudStreamTimer = null;
  }

  function scheduleWorkingCheck() {
    if (hudStateCheckTimer || hudStreamTimer || !hudEnabled || !hudHost || !hudHost.isConnected) return;
    hudStateCheckTimer = setTimeout(function() {
      hudStateCheckTimer = null;
      if (document.hidden || !hudEnabled || !hudHost || !hudHost.isConnected) return;
      domWorkCache.ts = 0; // 强制读取最新 DOM 状态
      var routeChanged = syncRouteChange();
      var m = pickActiveConversation(hudPayload);
      var working = computeIsWorking(m);
      if (routeChanged || working !== streamWasWorking) {
        renderHud();
        if (working) startStreamTimer();
      }
    }, 120);
  }

  function updateStreamSpeed() {
    if (document.hidden) return;
    var routeChanged = syncRouteChange();
    var now = Date.now();
    var m = pickActiveConversation(hudPayload);
    var isWorking = computeIsWorking(m);
    var stateChanged = (streamWasWorking !== isWorking);

    if (!streamWasWorking && isWorking) {
      streamEmaTps = null;
      streamLastTps = null;
      streamEvents = [];
      streamActive = false;
    } else if (streamWasWorking && !isWorking) {
      streamActive = false;
      streamLastTps = null;
      streamEmaTps = null;
      streamEvents = [];
    }
    streamWasWorking = isWorking;

    if (routeChanged || stateChanged) {
      renderHud();
    }

    if (!streamActive) {
      if (!isWorking && (!streamEvents.length || (now - streamLastAt) > 2200)) {
        // 回归空闲：彻底停止 250ms 定时器，空闲时 0 唤醒
        streamEvents = [];
        stopStreamTimer();
      }
      return;
    }
    if (now - streamLastAt > 2000) {
      streamActive = false;
      streamLastTps = null;
      streamEmaTps = null;
      streamEvents = [];
      renderHud();
      if (!isWorking) stopStreamTimer();
      return;
    }
    while (streamEvents.length && now - streamEvents[0].t > 2500) streamEvents.shift();
    if (streamEvents.length >= 2) {
      var span = Math.max(0.25, (now - streamEvents[0].t) / 1000);
      var sum = 0;
      for (var i = 0; i < streamEvents.length; i++) sum += streamEvents[i].tok;
      var rawTps = Math.max(1, sum / span);
      streamEmaTps = streamEmaTps ? (0.6 * streamEmaTps + 0.4 * rawTps) : rawTps;
      streamLastTps = Math.max(1, Math.round(streamEmaTps));
      renderHud();
    }
  }

  function pickActiveConversation(payload) {
    var routeId = getRouteConvId();
    // 严格按当前路由 /c/<uuid> 匹配，绝不将其他会话数据串到新建空对话或别的会话上
    if (!routeId) {
      hudActiveConvId = null;
      return null;
    }
    if (!payload) return null;

    if (payload.primary && payload.primary.convId && payload.primary.convId.toLowerCase() === routeId) {
      hudActiveConvId = payload.primary.convId;
      return payload.primary;
    }

    var cands = payload.candidates || [];
    for (var i = 0; i < cands.length; i++) {
      if (cands[i].convId && cands[i].convId.toLowerCase() === routeId) {
        hudActiveConvId = cands[i].convId;
        return cands[i];
      }
    }

    hudActiveConvId = routeId;
    return null;
  }

  function isVisibleButton(el) {
    if (!el || !el.isConnected) return false;
    try {
      if (el.id === '__agy_metrics_host') return false;
      if (el.closest && el.closest('#__agy_metrics_host, aside, nav, [data-sidebar-row-id], [data-sidebar-section-id], .agy-row-actions, [role="dialog"], [role="menu"], [role="listbox"]')) return false;
      if (el.getBoundingClientRect) {
        var r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
      }
    } catch (e) {}
    return true;
  }

  function isOverlayEl(el) {
    if (!el || el.nodeType !== 1) return true;
    var role = el.getAttribute ? el.getAttribute('role') : '';
    if (role === 'menu' || role === 'listbox' || role === 'dialog' || role === 'tooltip' || role === 'presentation') return true;
    if (el.hasAttribute && (el.hasAttribute('data-radix-popper-content-wrapper') || el.hasAttribute('data-floating-ui-portal'))) return true;
    try {
      if (window.getComputedStyle) {
        var st = window.getComputedStyle(el);
        if (st && (st.position === 'fixed' || st.position === 'absolute' || st.display === 'none')) return true;
      }
    } catch (e) {}
    return false;
  }

  function isHorizontalFlexRow(el) {
    if (!el || el.nodeType !== 1 || !window.getComputedStyle) return false;
    try {
      var st = window.getComputedStyle(el);
      if (!st) return false;
      if (st.display !== 'flex' && st.display !== 'inline-flex') return false;
      if (st.flexDirection && st.flexDirection.indexOf('column') !== -1) return false;
      var h = el.getBoundingClientRect ? el.getBoundingClientRect().height : 0;
      if (h > 84) return false;
      return true;
    } catch (e) {
      return false;
    }
  }

  function countFlowChildren(el) {
    var count = 0;
    var ch = el.children || el.childNodes || [];
    for (var c = 0; c < ch.length; c++) {
      var cn = ch[c];
      if (!cn || cn.nodeType !== 1 || cn.id === '__agy_metrics_host') continue;
      if (isOverlayEl(cn)) continue;
      count++;
    }
    return count;
  }

  function findModelSelectorAnchor() {
    if (!document.querySelectorAll) return null;
    var LABEL_RE = /^(Select model|Select a model|Change model|Model Selection|选择模型|切换模型)/i;
    var TEXT_RE = /(Gemini|Claude|GPT|Carbon|Neon|Hydrogen|Flash|Sonnet|Opus|Orchestrator|编排器|Select [Mm]odel|No Model Selected|选择模型|未选择模型)/;
    var modelBtn = null;

    try {
      // 优先直接匹配新版稳定的 data-testid 锚点（O(1) 且兼容“未选择模型”占位态）
      var triggers = document.querySelectorAll('[data-testid="model-selector-trigger"]');
      for (var ti = 0; ti < triggers.length; ti++) {
        if (isVisibleButton(triggers[ti])) {
          modelBtn = triggers[ti];
          break;
        }
      }
      if (!modelBtn) {
        var btns = document.querySelectorAll('button, [role="button"]');
        for (var i = 0; i < btns.length; i++) {
          var b = btns[i];
          if (!isVisibleButton(b)) continue;
          var aria = (b.getAttribute && b.getAttribute('aria-label')) || '';
          var origMap = attrOrigins ? attrOrigins.get(b) : null;
          var origAria = (origMap && origMap['aria-label']) ? origMap['aria-label'] : '';
          if (LABEL_RE.test(aria.trim()) || LABEL_RE.test(origAria.trim())) {
            modelBtn = b;
            break;
          }
        }
      }

      if (!modelBtn) {
        var inputs = document.querySelectorAll('[aria-label="Message input"], [aria-label="消息输入框"], textarea, [contenteditable="true"]');
        for (var j = 0; j < inputs.length; j++) {
          var box = inputs[j];
          for (var depth = 0; depth < 5 && box && box.parentElement; depth++) {
            box = box.parentElement;
            if (box.offsetHeight && box.offsetHeight > 420) break;
            if (!box.querySelectorAll) continue;
            var candBtns = box.querySelectorAll('button, [role="button"]');
            for (var k = 0; k < candBtns.length; k++) {
              var cb = candBtns[k];
              if (!isVisibleButton(cb)) continue;
              var txt = (cb.textContent || '').trim();
              if (txt && txt.length < 64 && TEXT_RE.test(txt)) {
                modelBtn = cb;
                break;
              }
            }
            if (modelBtn) break;
          }
          if (modelBtn) break;
        }
      }
    } catch (e) {}

    if (!modelBtn || !modelBtn.parentElement) return null;

    // 向上查找真正的水平 flex 工具栏行（忽略弹出的下拉菜单/浮层子节点，防止打开模型选择器时跳位到下方）
    var afterNode = modelBtn;
    var p = modelBtn.parentElement;
    var fallbackRow = null;
    var fallbackAfter = null;
    for (var up = 0; up < 5 && p && p.parentElement; up++) {
      var flowCount = countFlowChildren(p);
      var disp = '';
      try {
        if (window.getComputedStyle) disp = window.getComputedStyle(p).display || '';
      } catch (e) {}

      if (disp !== 'contents' && isHorizontalFlexRow(p)) {
        if (flowCount >= 2) {
          return { row: p, afterNode: afterNode, modelBtn: modelBtn };
        }
        if (!fallbackRow) {
          fallbackRow = p;
          fallbackAfter = afterNode;
        }
      }
      afterNode = p;
      p = p.parentElement;
    }

    if (fallbackRow && fallbackRow.insertBefore) {
      return { row: fallbackRow, afterNode: fallbackAfter, modelBtn: modelBtn };
    }
    if (!modelBtn.parentElement || !modelBtn.parentElement.insertBefore) return null;
    return { row: modelBtn.parentElement, afterNode: modelBtn, modelBtn: modelBtn };
  }

  function positionPopover() {
    if (!hudShadow || !hudHost || !hudExpanded) return;
    var popEl = (hudEls && hudEls.popEl) || hudShadow.getElementById('agy-pop');
    if (!popEl || !hudHost.getBoundingClientRect) return;
    var rect = hudHost.getBoundingClientRect();
    var vw = window.innerWidth || 1200;
    var vh = window.innerHeight || 800;
    var popW = 364;
    var left = Math.max(8, Math.min(rect.left, vw - popW - 8));
    popEl.style.left = Math.round(left) + 'px';
    if (rect.top < 320) {
      popEl.style.bottom = 'auto';
      popEl.style.top = Math.round(rect.bottom + 8) + 'px';
    } else {
      popEl.style.top = 'auto';
      popEl.style.bottom = Math.round(vh - rect.top + 8) + 'px';
    }
  }

  function hasNativeContextIndicator() {
    try {
      var el = document.querySelector && document.querySelector('[data-testid="context-usage-indicator"]');
      if (!el || !el.isConnected) return false;
      var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      return !!(r && r.width > 0 && r.height > 0);
    } catch (e) {
      return false;
    }
  }

  function createHudHost() {
    if (hudHost || typeof document.createElement !== 'function') return;
    hudCapOverride = parseInt(loadStorage('__agy_hud_ctx_cap', '0'), 10) || 0;
    var savedStyle = loadStorage('__agy_hud_style', 'full');
    hudStyle = (savedStyle === 'speed') ? 'speed' : 'full';

    hudHost = document.createElement('div');
    hudHost.id = '__agy_metrics_host';
    hudHost.style.cssText = 'display:inline-flex;align-items:center;height:28px;min-width:0;max-width:100%;flex:0 1 auto;overflow:hidden;margin-left:2px;user-select:none;font-family:inherit;';
    if (typeof hudHost.attachShadow === 'function') {
      hudShadow = hudHost.attachShadow({ mode: 'open' });
    } else {
      hudShadow = hudHost;
    }

    hudShadow.innerHTML =
      '<style>' +
      ':host{--agy-accent:#3b82f6;--agy-accent-soft:rgba(59,130,246,0.16);--agy-accent-mid:rgba(59,130,246,0.45);display:inline-flex;min-width:0;max-width:100%;overflow:hidden;}' +
      '.wrap{position:relative;display:inline-flex;align-items:center;height:28px;min-width:0;max-width:100%;overflow:hidden;font-size:12px;line-height:16px;color:var(--agy-hud-fg,rgba(226,232,240,0.78));}' +
      '.wrap.light{color:var(--agy-hud-fg,rgba(30,41,59,0.75));}' +
      '.chip{display:inline-flex;align-items:center;gap:5px;padding:0 7px;height:28px;min-width:0;max-width:100%;overflow:hidden;border:none;outline:none;border-radius:6px;background:transparent;color:inherit;font:inherit;line-height:16px;cursor:pointer;white-space:nowrap;transition:background .12s,color .12s;}' +
      '.chip svg{display:block;flex-shrink:0;}' +
      '.chip span{line-height:16px;}' +
      '.chip-num{font-variant-numeric:tabular-nums;}' +
      '.chip:focus{outline:none;}' +
      '.chip:focus-visible{box-shadow:0 0 0 1.5px rgba(148,163,184,0.45);}' +
      '.chip:hover,.wrap.expanded .chip{background:rgba(148,163,184,0.12);color:#f8fafc;}' +
      '.wrap.light .chip:hover,.wrap.light.expanded .chip{background:rgba(15,23,42,0.06);color:#0f172a;}' +
      '.dot{width:6px;height:6px;border-radius:50%;display:inline-block;flex-shrink:0;}' +
      '.dot.live{background:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,0.22);animation:soft-pulse 1.4s ease-in-out infinite;}' +
      '.dot.bolt{display:none;}' +
      '.dot.idle{display:none;}' +
      '@keyframes soft-pulse{0%,100%{opacity:1;}50%{opacity:.4;}}' +
      '.mid-dot{opacity:.38;padding:0 1px;}' +
      '.mono{font-family:inherit;font-variant-numeric:tabular-nums;}' +
      '.pop{display:none;position:fixed;width:360px;padding:12px 14px;border-radius:12px;background:rgba(20,23,31,0.96);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,0.10);box-shadow:0 12px 32px rgba(0,0,0,0.42);z-index:2147483000;color:#e5e7eb;font-family:inherit;}' +
      '.wrap.light .pop{background:rgba(255,255,255,0.98);border-color:rgba(15,23,42,0.11);box-shadow:0 12px 32px rgba(15,23,42,0.12);color:#111827;}' +
      '.wrap.expanded .pop{display:block;}' +
      '.pop-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;}' +
      '.head-left{display:flex;align-items:center;gap:6px;min-width:0;}' +
      '.model-name{font-weight:600;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.conv-tag{font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(148,163,184,0.12);opacity:.62;font-family:inherit;font-variant-numeric:tabular-nums;flex-shrink:0;}' +
      '.head-right{display:flex;align-items:center;gap:6px;flex-shrink:0;}' +
      '.zh-toggle{border:1px solid rgba(148,163,184,0.28);background:transparent;color:inherit;border-radius:999px;padding:1.5px 7px;font-size:10px;line-height:1.4;cursor:pointer;opacity:.82;transition:all .12s;white-space:nowrap;}' +
      '.zh-toggle:hover{opacity:1;background:rgba(148,163,184,0.16);}' +
      '.zh-toggle.en{border-color:rgba(245,158,11,0.45);color:#fbbf24;opacity:1;}' +
      '.wrap.light .zh-toggle.en{color:#b45309;border-color:rgba(180,83,9,0.35);}' +
      '.status-tag{display:inline-flex;align-items:center;gap:5px;font-size:10px;padding:2px 7px;border-radius:999px;background:rgba(148,163,184,0.12);opacity:.78;white-space:nowrap;flex-shrink:0;}' +
      '.status-tag.live{background:rgba(59,130,246,0.14);color:#60a5fa;opacity:1;}' +
      '.wrap.light .status-tag.live{background:rgba(37,99,235,0.09);color:#2563eb;}' +
      '.ctx-block{padding:9px 10px;border-radius:9px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);margin-bottom:9px;}' +
      '.wrap.light .ctx-block{background:#f8fafc;border-color:rgba(15,23,42,0.08);}' +
      '.ctx-row{display:flex;justify-content:space-between;align-items:baseline;font-size:11px;margin-bottom:6px;}' +
      '.ctx-title{font-weight:500;opacity:.78;}' +
      '.stack-track{display:flex;height:6px;border-radius:999px;background:rgba(148,163,184,0.18);overflow:hidden;margin-bottom:7px;gap:1px;}' +
      '.stack-seg{height:100%;transition:width .25s ease;min-width:0;}' +
      '.seg-cache{background:#3b82f6;}' +
      '.wrap.light .seg-cache{background:#2563eb;}' +
      '.seg-input{background:rgba(96,165,250,0.48);}' +
      '.wrap.light .seg-input{background:#93c5fd;}' +
      '.seg-out{background:rgba(148,163,184,0.55);}' +
      '.wrap.light .seg-out{background:#cbd5e1;}' +
      '.stack-track.warn .seg-cache{background:#f59e0b;}' +
      '.stack-track.danger .seg-cache{background:#ef4444;}' +
      '.legend-row{display:flex;flex-wrap:wrap;gap:10px;font-size:10px;opacity:.72;margin-bottom:7px;}' +
      '.leg{display:inline-flex;align-items:center;gap:4px;}' +
      '.leg-dot{width:6px;height:6px;border-radius:50%;display:inline-block;}' +
      '.cap-row{display:flex;align-items:center;justify-content:space-between;font-size:10px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.12);}' +
      '.cap-row+.cap-row{margin-top:6px;}' +
      '.wrap.light .cap-row{border-top-color:rgba(15,23,42,0.07);}' +
      '.cap-label{opacity:.65;}' +
      '.cap-group{display:flex;gap:3px;}' +
      '.cap-btn{border:1px solid transparent;background:transparent;color:inherit;opacity:.72;border-radius:5px;padding:1.5px 5px;font-size:10px;cursor:pointer;transition:all .12s;}' +
      '.cap-btn:hover{opacity:1;background:rgba(148,163,184,0.12);}' +
      '.cap-btn.active{opacity:1;background:#f3f4f6;color:#111827;font-weight:600;}' +
      '.wrap.light .cap-btn.active{background:#111827;color:#ffffff;}' +
      '.cap-note{font-size:9.5px;opacity:.5;line-height:1.35;margin-top:5px;}' +
      '.tele-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);grid-auto-rows:1fr;border:1px solid rgba(255,255,255,0.08);border-radius:9px;overflow:hidden;margin-bottom:9px;}' +
      '.wrap.light .tele-grid{border-color:rgba(15,23,42,0.08);}' +
      '.tele-cell{display:flex;flex-direction:column;justify-content:center;min-width:0;padding:7px 9px;background:transparent;}' +
      '.tele-cell:nth-child(1),.tele-cell:nth-child(2){border-bottom:1px solid rgba(255,255,255,0.07);}' +
      '.tele-cell:nth-child(odd){border-right:1px solid rgba(255,255,255,0.07);}' +
      '.wrap.light .tele-cell:nth-child(1),.wrap.light .tele-cell:nth-child(2){border-bottom-color:rgba(15,23,42,0.07);}' +
      '.wrap.light .tele-cell:nth-child(odd){border-right-color:rgba(15,23,42,0.07);}' +
      '.tele-cell .k{font-size:9.5px;opacity:.58;margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.tele-cell .v{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.steps-title{display:flex;justify-content:space-between;align-items:center;font-size:10.5px;font-weight:600;opacity:.78;margin-bottom:4px;}' +
      '.steps-hint{font-size:9.5px;font-weight:400;opacity:.5;}' +
      '.steps-list{display:flex;flex-direction:column;gap:2px;font-size:10px;font-family:inherit;font-variant-numeric:tabular-nums;}' +
      '.step-head{display:grid;grid-template-columns:46px 34px 46px 42px 34px 1fr;gap:4px;padding:2px 4px;font-size:9px;opacity:.48;font-family:inherit;border-bottom:1px solid rgba(148,163,184,0.12);margin-bottom:2px;}' +
      '.wrap.light .step-head{border-bottom-color:rgba(15,23,42,0.08);}' +
      '.step-row{display:grid;grid-template-columns:46px 34px 46px 42px 34px 1fr;align-items:center;gap:4px;padding:2.5px 4px;border-radius:4px;}' +
      '.step-row:nth-child(odd){background:rgba(148,163,184,0.05);}' +
      '.wrap.light .step-row:nth-child(odd){background:rgba(15,23,42,0.025);}' +
      '.st-kind{font-family:inherit;font-size:9.5px;opacity:.68;}' +
      '.st-dt{opacity:.58;text-align:right;}' +
      '.st-tps{position:relative;text-align:right;padding-right:4px;overflow:hidden;border-radius:3px;}' +
      '.st-bar{position:absolute;left:0;top:1px;bottom:1px;background:rgba(148,163,184,0.18);z-index:-1;border-radius:3px;}' +
      '.wrap.light .st-bar{background:rgba(15,23,42,0.08);}' +
      '.warn-tip{margin-top:8px;padding:6px 8px;border-radius:7px;background:rgba(245,158,11,0.10);border:1px solid rgba(245,158,11,0.24);color:#fbbf24;font-size:10px;display:flex;align-items:center;justify-content:space-between;gap:8px;}' +
      '.wrap.light .warn-tip{background:rgba(245,158,11,0.10);color:#92400e;}' +
      '.compact-btn{border:1px solid rgba(245,158,11,0.45);background:rgba(245,158,11,0.18);color:inherit;border-radius:5px;padding:2px 7px;font-size:10px;font-weight:600;cursor:pointer;white-space:nowrap;flex-shrink:0;transition:background .12s;}' +
      '.compact-btn:hover{background:rgba(245,158,11,0.30);}' +
      '.empty{font-size:11px;opacity:.65;padding:8px 4px 2px;text-align:center;}' +
      '</style>' +
      '<div class="wrap dark" id="agy-wrap">' +
        '<div class="pop" id="agy-pop"><div id="agy-pop-body"></div></div>' +
        '<button type="button" class="chip" id="agy-chip" title="点击展开上下文与 Token 遥测详情">' +
          '<svg width="14" height="14" viewBox="0 0 16 16" style="transform:rotate(-90deg);flex-shrink:0">' +
            '<circle cx="8" cy="8" r="5.5" fill="none" stroke="rgba(148,163,184,0.26)" stroke-width="2"></circle>' +
            '<circle id="agy-ring" cx="8" cy="8" r="5.5" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linecap="round"></circle>' +
          '</svg>' +
          '<span id="agy-ctx-text" class="chip-num">0 / 1M</span>' +
          '<span class="mid-dot">·</span>' +
          '<span class="dot idle" id="agy-spd-dot"></span>' +
          '<span id="agy-spd-text" class="chip-num">- tok/s</span>' +
        '</button>' +
      '</div>';

    hudWrap = hudShadow.getElementById('agy-wrap');
    var chipEl = hudShadow.getElementById('agy-chip');
    var popEl = hudShadow.getElementById('agy-pop');
    var ringEl = hudShadow.getElementById('agy-ring');
    hudEls = {
      ring: ringEl,
      ringSvg: (ringEl && ringEl.parentNode) ? ringEl.parentNode : null,
      ctxText: hudShadow.getElementById('agy-ctx-text'),
      midDot: hudShadow.querySelector ? hudShadow.querySelector('.mid-dot') : null,
      spdText: hudShadow.getElementById('agy-spd-text'),
      spdDot: hudShadow.getElementById('agy-spd-dot'),
      popEl: popEl,
      popBody: hudShadow.getElementById('agy-pop-body')
    };

    if (chipEl) {
      chipEl.addEventListener('click', function(e) {
        e.stopPropagation();
        hudExpanded = !hudExpanded;
        renderHud();
        if (hudExpanded) positionPopover();
      });
    }

    if (popEl) {
      popEl.addEventListener('click', function(e) {
        e.stopPropagation();
        var zhBtn = e.target && e.target.closest ? e.target.closest('.zh-toggle') : null;
        if (zhBtn) {
          toggleZhEnabled();
          return;
        }
        var cmpBtn = e.target && e.target.closest ? e.target.closest('.compact-btn') : null;
        if (cmpBtn) {
          fillCompactCommand();
          return;
        }
        var styleBtn = e.target && e.target.closest ? e.target.closest('.style-btn[data-style]') : null;
        if (styleBtn) {
          var nextStyle = styleBtn.getAttribute('data-style') === 'speed' ? 'speed' : 'full';
          if (hudStyle !== nextStyle) {
            hudStyle = nextStyle;
            saveStorage('__agy_hud_style', hudStyle);
            renderHud();
            if (hudExpanded) positionPopover();
          }
          return;
        }
        var btn = e.target && e.target.closest ? e.target.closest('.cap-btn[data-cap]') : null;
        if (btn) {
          var v = parseInt(btn.getAttribute('data-cap') || '0', 10);
          hudCapOverride = isNaN(v) ? 0 : v;
          saveStorage('__agy_hud_ctx_cap', hudCapOverride);
          renderHud();
        }
      });
    }
  }

  function toggleZhEnabled() {
    try {
      window.__agy_zh_enabled = !(window.__agy_zh_enabled !== false);
    } catch (e) {}
    renderHud();
  }

  function fillCompactCommand() {
    try {
      var input = null;
      var cands = document.querySelectorAll('[aria-label="Message input"], [aria-label="消息输入框"], [role="textbox"][contenteditable="true"], [contenteditable="true"], textarea');
      for (var i = 0; i < cands.length; i++) {
        var el = cands[i];
        if (!el || !el.isConnected) continue;
        if (el.closest && el.closest('#__agy_metrics_host, aside, nav, [role="dialog"]')) continue;
        var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (r && r.width > 80 && r.height > 12) {
          input = el;
          break;
        }
      }
      if (!input) return;
      hudExpanded = false;
      renderHud();
      input.focus();
      if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
        var proto = input.tagName === 'INPUT' ? window.HTMLInputElement.prototype : window.HTMLTextAreaElement.prototype;
        var setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
        if (setter && setter.set) setter.set.call(input, '/compact');
        else input.value = '/compact';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        var sel = window.getSelection ? window.getSelection() : null;
        if (sel && document.createRange) {
          var range = document.createRange();
          range.selectNodeContents(input);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        var ok = false;
        try { ok = document.execCommand && document.execCommand('insertText', false, '/compact'); } catch (e) {}
        if (!ok) {
          input.textContent = '/compact';
          input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '/compact' }));
        }
      }
    } catch (e) {}
  }

  function measureHudAvailWidth() {
    var avail = 999;
    try {
      var rowEl = hudHost && hudHost.parentElement;
      if (rowEl && rowEl.getBoundingClientRect) {
        var pr = rowEl.getBoundingClientRect();
        if (pr.width > 0) {
          var siblingsW = 0;
          var ch = rowEl.children || [];
          for (var si = 0; si < ch.length; si++) {
            var sib = ch[si];
            if (!sib || sib === hudHost || isOverlayEl(sib)) continue;
            var sr = sib.getBoundingClientRect ? sib.getBoundingClientRect() : null;
            if (sr && sr.width > 0) siblingsW += sr.width + 6;
          }
          avail = Math.max(0, pr.width - siblingsW - 12);
        }
      }
    } catch (e) {}
    hudAvailWidth = avail;
    return avail;
  }

  function scheduleHudResize() {
    if (hudResizeRaf) return;
    var run = function() {
      hudResizeRaf = 0;
      if (!hudHost || !hudHost.isConnected) return;
      measureHudAvailWidth();
      if (hudExpanded) positionPopover();
      renderHud();
    };
    if (!document.hidden && typeof window.requestAnimationFrame === 'function') {
      hudResizeRaf = window.requestAnimationFrame(run);
    } else {
      hudResizeRaf = setTimeout(run, 16);
    }
  }

  function attachRowResizeObserver(row) {
    if (typeof ResizeObserver !== 'function' || !row) return;
    if (hudObservedRow === row && hudResizeObserver) return;
    try {
      if (hudResizeObserver) hudResizeObserver.disconnect();
      hudObservedRow = row;
      hudResizeObserver = new ResizeObserver(scheduleHudResize);
      hudResizeObserver.observe(row);
    } catch (e) {}
  }

  function ensureHudMounted(skipRender) {
    if (!hudEnabled) {
      if (hudHost && hudHost.parentNode) hudHost.parentNode.removeChild(hudHost);
      hudExpanded = false;
      return;
    }

    // 稳定锚定保护：若已挂载在合法的水平 flex 工具栏且模型按钮仍在其中，
    // 不要因打开模型下拉菜单触发 DOM 变动而重排/挪动小组件位置
    if (
      hudHost && hudHost.isConnected &&
      hudAnchorBtn && hudAnchorBtn.isConnected &&
      hudHost.parentElement &&
      hudHost.parentElement.contains(hudAnchorBtn) &&
      isHorizontalFlexRow(hudHost.parentElement)
    ) {
      attachRowResizeObserver(hudHost.parentElement);
      if (!skipRender) renderHud();
      return;
    }

    var anchor = findModelSelectorAnchor();
    if (!anchor) {
      if (hudHost && hudHost.parentNode) hudHost.parentNode.removeChild(hudHost);
      hudExpanded = false;
      hudAnchorBtn = null;
      return;
    }

    if (!hudHost) createHudHost();
    if (!hudHost) return;

    var row = anchor.row;
    var afterNode = anchor.afterNode;
    hudAnchorBtn = anchor.modelBtn;

    if (hudHost.parentNode !== row || hudHost.previousElementSibling !== afterNode) {
      row.insertBefore(hudHost, afterNode.nextSibling);
    }

    attachRowResizeObserver(row);
    measureHudAvailWidth();

    try {
      if (window.getComputedStyle) {
        var rowStyle = window.getComputedStyle(row);
        if (rowStyle && rowStyle.justifyContent === 'space-between') {
          hudHost.style.marginRight = 'auto';
        } else {
          hudHost.style.marginRight = '';
        }
        var btnStyle = window.getComputedStyle(hudAnchorBtn);
        if (btnStyle && hudWrap) {
          if (btnStyle.fontFamily) {
            hudHost.style.fontFamily = btnStyle.fontFamily;
            hudWrap.style.fontFamily = btnStyle.fontFamily;
          }
          if (btnStyle.fontSize) hudWrap.style.fontSize = btnStyle.fontSize;
          if (btnStyle.fontWeight) hudWrap.style.fontWeight = btnStyle.fontWeight;
          if (btnStyle.color) hudWrap.style.setProperty('--agy-hud-fg', btnStyle.color);
        }
      }
    } catch (e) {}

    if (!skipRender) renderHud();
  }

  function scheduleHudRemount() {
    if (hudRemountTimer) return;
    hudRemountTimer = setTimeout(function() {
      hudRemountTimer = null;
      ensureHudMounted();
    }, 80);
  }

  function renderHud() {
    if (!hudShadow || !hudWrap) return;
    if (!hudEnabled || !hudHost || !hudHost.isConnected) {
      hudWrap.style.display = 'none';
      return;
    }
    hudWrap.style.display = 'inline-flex';

    var isDark = detectDarkTheme();
    hudWrap.classList.toggle('dark', isDark);
    hudWrap.classList.toggle('light', !isDark);
    hudWrap.classList.toggle('expanded', hudExpanded);

    syncRouteChange();
    var m = pickActiveConversation(hudPayload);
    var anchorModel = inferAnchorModelInfo();
    var ring = hudEls ? hudEls.ring : hudShadow.getElementById('agy-ring');
    var ctxText = hudEls ? hudEls.ctxText : hudShadow.getElementById('agy-ctx-text');
    var spdText = hudEls ? hudEls.spdText : hudShadow.getElementById('agy-spd-text');
    var spdDot = hudEls ? hudEls.spdDot : hudShadow.getElementById('agy-spd-dot');
    var popBody = hudEls ? hudEls.popBody : hudShadow.getElementById('agy-pop-body');

    var autoLimit = m ? (m.contextLimit || anchorModel.limit) : anchorModel.limit;
    var limit = hudCapOverride > 0 ? hudCapOverride : autoLimit;
    var ctxTok = m ? (m.contextTokens || 0) : 0;
    var pct = limit > 0 ? Math.min(100, (100 * ctxTok / limit)) : 0;
    var pctStr = pct.toFixed(1) + '%';

    // 使用 ResizeObserver / 挂载时缓存的可用宽度，避免每次渲染强制同步布局
    var availWidth = hudAvailWidth;
    var speedOnly = hudStyle === 'speed';
    // 4 档自适应：full (>=260) / compact (>=165) / ctx-only (>=78) / icon-only (<78)
    var mode = speedOnly
      ? (availWidth >= 140 ? 'full' : 'compact')
      : (availWidth >= 260 ? 'full' : (availWidth >= 165 ? 'compact' : (availWidth >= 78 ? 'ctx' : 'icon')));
    var isWorking = computeIsWorking(m);
    streamWasWorking = isWorking;
    try { window.__agy_hud_working = isWorking; } catch (e) {}
    if (isWorking) {
      startStreamTimer();
    } else if (streamActive || streamLastTps !== null) {
      streamActive = false;
      streamLastTps = null;
      streamEmaTps = null;
      streamEvents = [];
    }
    var liveTps = (isWorking && streamActive && streamLastTps)
      ? streamLastTps
      : (isWorking && m && m.currentTurnTps !== null && m.currentTurnTps !== undefined
        ? (mode === 'compact' ? Math.round(m.currentTurnTps) : m.currentTurnTps)
        : null);
    var idleTps = m ? (m.lastTurnAvgTps || m.avgTps || m.lastTps) : null;

    var zhOn = window.__agy_zh_enabled !== false;
    var chipRenderKey = [
      isDark ? 1 : 0, hudExpanded ? 1 : 0, mode, hudStyle,
      m ? m.convId : '', m ? m.updatedAt : 0,
      ctxTok, limit, isWorking ? 1 : 0, liveTps, idleTps,
      zhOn ? 1 : 0
    ].join('|');

    if (chipRenderKey !== lastHudRenderKey) {
      lastHudRenderKey = chipRenderKey;

      var ringSvg = hudEls ? hudEls.ringSvg : (ring && ring.parentNode ? ring.parentNode : null);
      if (ringSvg && ringSvg.style) {
        ringSvg.style.display = speedOnly ? 'none' : '';
      }
      if (ring && !speedOnly) {
        var circ = 2 * Math.PI * 5.5;
        var offset = circ * (1 - Math.min(1, pct / 100));
        var ringStroke = !m ? '#94a3b8' : (pct >= 85 ? '#ef4444' : (pct >= 65 ? '#f59e0b' : (isDark ? '#60a5fa' : '#2563eb')));
        ring.setAttribute('stroke', ringStroke);
        ring.setAttribute('stroke-dasharray', circ.toFixed(2));
        ring.setAttribute('stroke-dashoffset', offset.toFixed(2));
      }

      var midDot = hudEls ? hudEls.midDot : (hudShadow.querySelector ? hudShadow.querySelector('.mid-dot') : null);
      var showSpd = speedOnly || (mode === 'full' || mode === 'compact');

      if (ctxText) {
        if (speedOnly || mode === 'icon') {
          ctxText.style.display = 'none';
        } else {
          ctxText.style.display = '';
          if (!m) {
            ctxText.textContent = mode === 'full' ? ('0 / ' + formatTok(limit)) : '0';
          } else if (mode === 'full') {
            ctxText.textContent = formatTok(ctxTok) + ' / ' + formatTok(limit) + ' (' + pctStr + ')';
          } else {
            ctxText.textContent = formatTok(ctxTok) + ' (' + Math.round(pct) + '%)';
          }
        }
      }

      if (midDot) midDot.style.display = (!speedOnly && showSpd) ? '' : 'none';

      if (spdDot && spdText) {
        if (!showSpd) {
          spdDot.style.display = 'none';
          spdText.style.display = 'none';
        } else {
          spdDot.style.display = '';
          spdText.style.display = '';
          if (isWorking) {
            spdDot.className = 'dot live';
            spdText.textContent = liveTps !== null
              ? (mode === 'compact' ? (liveTps + ' t/s') : ('工作中 ' + liveTps + ' tok/s'))
              : '工作中';
          } else {
            spdDot.className = 'dot idle';
            if (idleTps !== null && idleTps !== undefined) {
              spdText.textContent = mode === 'compact'
                ? (Math.round(idleTps) + ' t/s')
                : ('上次平均 ' + idleTps + ' tok/s');
            } else {
              spdText.textContent = !m ? (speedOnly ? '- tok/s' : '新对话') : '暂无测速';
            }
          }
        }
      }
    }

    if (!hudExpanded) {
      lastPopRenderKey = '';
      return;
    }

    positionPopover();

    if (popBody) {
      var nativeCtx = hasNativeContextIndicator();
      var popWorking = isWorking;
      var popRenderKey = [
        isDark ? 1 : 0, zhOn ? 1 : 0, hudCapOverride, hudStyle, nativeCtx ? 1 : 0, limit,
        popWorking ? 1 : 0, anchorModel.name,
        m ? m.convId : '', m ? m.updatedAt : 0,
        m ? m.modelSteps : 0, m ? m.totalOutputTokens : 0, ctxTok
      ].join('|');
      if (popRenderKey === lastPopRenderKey) return;
      lastPopRenderKey = popRenderKey;

      var capPresets = (MODEL_LIMITS_CFG && MODEL_LIMITS_CFG.presets) || [0, 1000000, 512000, 272000, 256000, 200000];
      var capBtns = capPresets.map(function(val) {
        var label = val === 0 ? '自动' : formatTok(val);
        var active = hudCapOverride === val ? ' active' : '';
        return '<button class="cap-btn' + active + '" data-cap="' + val + '">' + label + '</button>';
      }).join('');
      var styleRowHtml =
        '<div class="cap-row"><span class="cap-label">底栏样式</span><div class="cap-group">' +
          '<button class="cap-btn style-btn' + (hudStyle === 'full' ? ' active' : '') + '" data-style="full">完整</button>' +
          '<button class="cap-btn style-btn' + (hudStyle === 'speed' ? ' active' : '') + '" data-style="speed">仅速度</button>' +
        '</div></div>' +
        (nativeCtx ? '<div class="cap-note">已检测到新版原生上下文指示器，可切换“仅速度”避免底栏重复显示圆环</div>' : '');

      var zhBtnHtml = '<button type="button" class="zh-toggle' + (zhOn ? '' : ' en') + '" title="点击原地切换中/英文（免刷新）">' + (zhOn ? '中' : 'EN') + '</button>';

      if (!m) {
        var emptyBadge = popWorking
          ? '<span class="status-tag live"><i class="dot live"></i>实时运行</span>'
          : '<span class="status-tag">新对话</span>';
        popBody.innerHTML =
          '<div class="pop-head">' +
            '<div class="head-left"><span class="model-name">' + escapeHtml(anchorModel.name) + '</span></div>' +
            '<div class="head-right">' + zhBtnHtml + emptyBadge + '</div>' +
          '</div>' +
          '<div class="ctx-block">' +
            '<div class="ctx-row">' +
              '<span class="ctx-title">上下文窗口</span>' +
              '<span class="mono">0 / ' + formatExact(limit) + ' (0.0%)</span>' +
            '</div>' +
            '<div class="stack-track"></div>' +
            '<div class="cap-row"><span class="cap-label">窗口基准</span><div class="cap-group">' + capBtns + '</div></div>' +
            styleRowHtml +
            '<div class="cap-note">注：Gemini 底层支持 1M，Antigravity 常在 256K~512K 触发自动压缩</div>' +
          '</div>' +
          '<div class="empty">当前为新对话，发送消息并完成首次模型调用后自动展示遥测数据。</div>';
        return;
      }

      var cacheTok = m.cacheTokens || 0;
      var inputTok = m.inputTokens || 0;
      var outTok = m.lastOutputTokens || 0;
      var cachePct = limit > 0 ? Math.min(100, (100 * cacheTok / limit)) : 0;
      var inputPct = limit > 0 ? Math.min(Math.max(0, 100 - cachePct), (100 * inputTok / limit)) : 0;
      var outPct = limit > 0 ? Math.min(Math.max(0, 100 - cachePct - inputPct), (100 * outTok / limit)) : 0;

      var steps = (m.recentSteps || []).slice().reverse();
      var maxStepTps = 1;
      for (var i = 0; i < steps.length; i++) {
        if (steps[i].tps && steps[i].tps > maxStepTps) maxStepTps = steps[i].tps;
      }
      var rowsHtml = steps.map(function(s) {
        var w = s.tps ? Math.max(8, Math.round(100 * s.tps / maxStepTps)) : 0;
        var tpsLabel = s.tps ? (s.tps + ' t/s') : '-';
        var dtLabel = s.dt !== null && s.dt !== undefined ? (s.dt + 's') : '-';
        var shortId = (s.label || ('#' + s.step)).replace(/^第/, 'R').replace(/轮·/, '·');
        return '<div class="step-row" title="上下文 ' + formatExact(s.ctx) + '｜输出 ' + formatExact(s.out) + '｜耗时 ' + dtLabel + '">' +
          '<span class="st-id">' + shortId + '</span>' +
          '<span class="st-kind">' + (s.kind || '调用') + '</span>' +
          '<span class="st-ctx">' + formatTok(s.ctx) + '</span>' +
          '<span class="st-out">' + formatTok(s.out) + '</span>' +
          '<span class="st-dt">' + dtLabel + '</span>' +
          '<span class="st-tps">' + tpsLabel + '<i class="st-bar" style="width:' + w + '%"></i></span>' +
        '</div>';
      }).join('');

      var tipHtml = pct >= 50
        ? '<div class="warn-tip"><span>上下文已过半，可压缩历史释放窗口</span><button type="button" class="compact-btn">填入 /compact</button></div>'
        : '';

      var statusBadge = popWorking
        ? '<span class="status-tag live"><i class="dot live"></i>实时运行</span>'
        : '<span class="status-tag">空闲</span>';
      var lastAvgVal = m.lastTurnAvgTps !== null && m.lastTurnAvgTps !== undefined ? (m.lastTurnAvgTps + ' tok/s') : '-';
      var lastE2eNote = (m.lastTurnE2eTps !== null && m.lastTurnE2eTps !== undefined && m.lastTurnAvgTps && Math.abs(m.lastTurnAvgTps - m.lastTurnE2eTps) >= 3)
        ? ('｜含工具全程均速 ' + m.lastTurnE2eTps + ' tok/s')
        : '';
      var lastStepVal = m.lastTps !== null && m.lastTps !== undefined ? (m.lastTps + ' tok/s') : '-';
      var allAvgVal = m.avgTps !== null && m.avgTps !== undefined ? (m.avgTps + ' tok/s') : '-';
      var convShort = m.convShort ? '<span class="conv-tag">#' + escapeHtml(m.convShort) + '</span>' : '';
      var turnDurSuffix = (m.lastTurnDurationSec !== null && m.lastTurnDurationSec !== undefined)
        ? (' · ' + (m.lastTurnDurationSec >= 60 ? (Math.floor(m.lastTurnDurationSec / 60) + 'm' + Math.round(m.lastTurnDurationSec % 60) + 's') : (m.lastTurnDurationSec + 's')))
        : '';

      popBody.innerHTML =
        '<div class="pop-head">' +
          '<div class="head-left"><span class="model-name">' + escapeHtml(m.modelName || '未知模型') + '</span>' + convShort + '</div>' +
          '<div class="head-right">' + zhBtnHtml + statusBadge + '</div>' +
        '</div>' +
        '<div class="ctx-block">' +
          '<div class="ctx-row">' +
            '<span class="ctx-title">上下文窗口</span>' +
            '<span class="mono">' + formatExact(ctxTok) + ' / ' + formatExact(limit) + ' (' + pctStr + ')</span>' +
          '</div>' +
          '<div class="stack-track' + (pct >= 85 ? ' danger' : (pct >= 65 ? ' warn' : '')) + '">' +
            (cachePct > 0 ? '<div class="stack-seg seg-cache" style="width:' + cachePct.toFixed(2) + '%" title="缓存读取: ' + formatExact(cacheTok) + '"></div>' : '') +
            (inputPct > 0 ? '<div class="stack-seg seg-input" style="width:' + inputPct.toFixed(2) + '%" title="新增输入: ' + formatExact(inputTok) + '"></div>' : '') +
            (outPct > 0 ? '<div class="stack-seg seg-out" style="width:' + outPct.toFixed(2) + '%" title="最近输出: ' + formatExact(outTok) + '"></div>' : '') +
          '</div>' +
          '<div class="legend-row">' +
            '<span class="leg"><i class="leg-dot" style="background:' + (isDark ? '#3b82f6' : '#2563eb') + '"></i>缓存 ' + formatTok(cacheTok) + ' (' + m.cacheHitRate + '%)</span>' +
            '<span class="leg"><i class="leg-dot" style="background:' + (isDark ? 'rgba(96,165,250,0.55)' : '#93c5fd') + '"></i>新增 ' + formatTok(inputTok) + '</span>' +
            '<span class="leg"><i class="leg-dot" style="background:' + (isDark ? 'rgba(148,163,184,0.6)' : '#cbd5e1') + '"></i>输出 ' + formatTok(outTok) + '</span>' +
          '</div>' +
          '<div class="cap-row"><span class="cap-label">窗口基准</span><div class="cap-group">' + capBtns + '</div></div>' +
          styleRowHtml +
          '<div class="cap-note">注：Gemini 底层支持 1M，Antigravity 常在 256K~512K 触发自动压缩</div>' +
        '</div>' +
        '<div class="tele-grid">' +
          '<div class="tele-cell" title="纯模型生成均速（不含工具执行等待）' + lastE2eNote + '"><div class="k">' + (popWorking ? '本轮模型均速' : '上次模型均速') + ' (' + (m.lastTurnSteps || 1) + '步' + turnDurSuffix + ')</div><div class="v mono">' + lastAvgVal + '</div></div>' +
          '<div class="tele-cell"><div class="k">最近单步速度</div><div class="v mono">' + lastStepVal + '</div></div>' +
          '<div class="tele-cell"><div class="k">全会话总平均</div><div class="v mono">' + allAvgVal + '</div></div>' +
          '<div class="tele-cell"><div class="k">本轮 / 累计产出</div><div class="v mono">' + formatTok(m.lastTurnOutputTokens) + ' / ' + formatTok(m.totalOutputTokens) + '</div></div>' +
        '</div>' +
        (rowsHtml ? '<div class="steps-title"><span>调用轨迹明细</span><span class="steps-hint">悬停查看精确字节</span></div><div class="step-head"><span>步次</span><span>类型</span><span>上下文</span><span>输出</span><span style="text-align:right">耗时</span><span style="text-align:right">速度</span></div><div class="steps-list">' + rowsHtml + '</div>' : '') +
        tipHtml;
    }
  }

  function initHud() {
    if (!document.body) return;
    ensureHudMounted();

    if (!hudDocClickHandler) {
      hudDocClickHandler = function(e) {
        if (!hudExpanded) return;
        if (hudHost && (e.target === hudHost || (hudHost.contains && hudHost.contains(e.target)))) return;
        hudExpanded = false;
        renderHud();
      };
      document.addEventListener('click', hudDocClickHandler);
    }

    if (!hudKeyHandler) {
      hudKeyHandler = function(e) {
        if (e && e.key === 'Escape' && hudExpanded) {
          hudExpanded = false;
          renderHud();
        }
      };
      document.addEventListener('keydown', hudKeyHandler);
    }

    if (!hudVisHandler && typeof document.addEventListener === 'function') {
      hudVisHandler = function() {
        if (!document.hidden) {
          cachedDarkTheme = null;
          domWorkCache.ts = 0;
          domDirty = true;
          ensureHudMounted();
        }
      };
      document.addEventListener('visibilitychange', hudVisHandler);
    }

    if (!hudResizeHandler && window.addEventListener) {
      hudResizeHandler = scheduleHudResize;
      window.addEventListener('resize', hudResizeHandler);
    }

    // 事件驱动监听主题切换（替代轮询读取 getComputedStyle）
    if (!hudThemeObserver && typeof MutationObserver === 'function' && document.documentElement) {
      hudThemeObserver = new MutationObserver(function() {
        var prev = cachedDarkTheme;
        var next = detectDarkTheme(true);
        if (next !== prev) renderHud();
      });
      try {
        hudThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
        if (document.body) {
          hudThemeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
        }
      } catch (e) {}
    }
  }

  function destroyHud() {
    try { if (hudThemeObserver) { hudThemeObserver.disconnect(); hudThemeObserver = null; } } catch (e) {}
    stopStreamTimer();
    try { if (hudRemountTimer) { clearTimeout(hudRemountTimer); hudRemountTimer = null; } } catch (e) {}
    try { if (hudStateCheckTimer) { clearTimeout(hudStateCheckTimer); hudStateCheckTimer = null; } } catch (e) {}
    if (hudResizeRaf) {
      try {
        if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(hudResizeRaf);
        clearTimeout(hudResizeRaf);
      } catch (e) {}
      hudResizeRaf = 0;
    }
    try { if (hudResizeObserver) { hudResizeObserver.disconnect(); hudResizeObserver = null; hudObservedRow = null; } } catch (e) {}
    try { if (hudResizeHandler && window.removeEventListener) { window.removeEventListener('resize', hudResizeHandler); hudResizeHandler = null; } } catch (e) {}
    try { if (hudDocClickHandler) { document.removeEventListener('click', hudDocClickHandler); hudDocClickHandler = null; } } catch (e) {}
    try { if (hudKeyHandler) { document.removeEventListener('keydown', hudKeyHandler); hudKeyHandler = null; } } catch (e) {}
    try { if (hudVisHandler) { document.removeEventListener('visibilitychange', hudVisHandler); hudVisHandler = null; } } catch (e) {}
    try {
      var old = document.getElementById('__agy_metrics_host');
      if (old && old.parentNode) old.parentNode.removeChild(old);
    } catch (e) {}
    hudHost = null;
    hudShadow = null;
    hudWrap = null;
    hudEls = null;
    cachedDarkTheme = null;
    hudAnchorBtn = null;
    hudExpanded = false;
    lastHudRenderKey = '';
    lastPopRenderKey = '';
    resetStreamState();
    try { delete window.__agy_hud_working; } catch (e) { window.__agy_hud_working = false; }
  }

  window.__agy_update_metrics = function(payload) {
    hudPayload = payload || null;
    var active = pickActiveConversation(hudPayload);
    if (active && active.isWorking) {
      startStreamTimer();
    }
    ensureHudMounted(true);
    renderHud();
  };

  try {
    Object.defineProperty(window, '__agy_hud_enabled', {
      configurable: true,
      get: function() { return hudEnabled; },
      set: function(v) { hudEnabled = !!v; ensureHudMounted(true); renderHud(); }
    });
  } catch (e) {}

  // ====== MutationObserver（关键修补：新增 attributes + attributeFilter）======
  var observer = new MutationObserver(function(mutations) {
    if (isRestoring) return;
    domDirty = true;
    if (hudEnabled) {
      var sawChildList = false;
      var sawStateHint = false;
      for (var m = 0; m < mutations.length; m++) {
        var mt = mutations[m].type;
        if (mt === 'characterData' || mt === 'childList') {
          recordStreamingMutation(mutations[m]);
        }
        if (mt === 'childList') { sawChildList = true; sawStateHint = true; }
        else if (mt === 'attributes') { sawStateHint = true; }
      }
      if (sawChildList && (!hudHost || !hudHost.isConnected)) {
        scheduleHudRemount();
      } else if (sawStateHint && !hudStreamTimer) {
        scheduleWorkingCheck();
      }
    }
    if (window.__agy_zh_enabled === false) return;
    var prevTouchedT = touchedText, prevTouchedA = touchedAttr, prevPending = pending.length - pendingHead;
    for (var i = 0; i < mutations.length; i++) {
      var mu = mutations[i];
      if (mu.type === 'attributes') {
        processElementAttrs(mu.target);
      } else if (mu.type === 'characterData') {
        processTextNode(mu.target);
      } else if (mu.type === 'childList') {
        for (var j = 0; j < mu.addedNodes.length; j++) enqueue(mu.addedNodes[j]);
      }
    }
    if (touchedText !== prevTouchedT || touchedAttr !== prevTouchedA || (pending.length - pendingHead) !== prevPending) {
      syncStats();
    }
  });

  function observe() {
    if (!document.body) return false;
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: TR_ATTRS
    });
    return true;
  }

  // ====== 还原英文（中英切换用）======
  function restoreEnglish() {
    var n = 0;
    if (textOrigins) {
      textOrigins.forEach(function (orig, node) {
        try {
          if (node && node.isConnected && node.textContent !== orig) { node.textContent = orig; n++; }
        } catch (e) {}
      });
      textOrigins.clear();
    }
    if (attrOrigins) {
      attrOrigins.forEach(function (map, el) {
        try {
          if (!el || !el.isConnected) return;
          for (var k in map) { el.setAttribute(k, map[k]); n++; }
        } catch (e) {}
      });
      attrOrigins.clear();
    }
    return n;
  }

  // ====== 开关：可随时中英切换 ======
  try {
    Object.defineProperty(window, '__agy_zh_enabled', {
      configurable: true,
      get: function() { return window.__agy_zh_flag !== false; },
      set: function(v) {
        var nextFlag = !!v;
        if (window.__agy_zh_flag === nextFlag) return;
        window.__agy_zh_flag = nextFlag;
        if (nextFlag) {
          // 重置节点缓存，保证还原英文后再切回中文时所有节点都能重新翻译
          textSeen = HAS_WEAKSET ? new WeakSet() : null;
          textOrigin = HAS_WEAKMAP ? new WeakMap() : null;
          attrOrigin = HAS_WEAKMAP ? new WeakMap() : null;
          rescanWalker = null;
          domDirty = true;
          observe();
          if (document.body) walkAndTranslate(document.body);
        } else {
          // 保持 observer 运行以维持 HUD 流式测速与重挂；用 takeRecords() 清空同步还原产生的微任务队列
          isRestoring = true;
          try {
            restored = restoreEnglish();
          } finally {
            try { observer.takeRecords(); } catch (e) {}
            isRestoring = false;
          }
          textSeen = HAS_WEAKSET ? new WeakSet() : null;
          textOrigin = HAS_WEAKMAP ? new WeakMap() : null;
          attrOrigin = HAS_WEAKMAP ? new WeakMap() : null;
          rescanWalker = null;
        }
        syncStats();
        renderHud();
      }
    });
    // 热升级时保留用户手动原地切换的 EN/中 状态（--metrics-only 模式下始终为 false）
    window.__agy_zh_flag = INIT_ZH ? (prevZhFlag !== null ? prevZhFlag : true) : false;
  } catch (e) { /* 环境不支持时退化为始终启用 */ }

  // 供热升级与外部调用：断开监听、清理全局钩子并还原英文
  window.__agy_zh_uninstall = function () {
    try { observer.disconnect(); } catch (e) {}
    try { if (rescanTimer) { clearInterval(rescanTimer); rescanTimer = null; } } catch (e) {}
    try { if (rescanContTimer) { clearTimeout(rescanContTimer); rescanContTimer = null; } } catch (e) {}
    pending = [];
    pendingHead = 0;
    if (pendingMap) pendingMap.clear();
    rescanWalker = null;
    destroyHud();
    var count = restoreEnglish();
    try { delete window.__agy_update_metrics; } catch (e) { window.__agy_update_metrics = undefined; }
    try { delete window.__agy_dict; } catch (e) { window.__agy_dict = undefined; }
    try { delete window.__agy_zh_stats; } catch (e) { window.__agy_zh_stats = undefined; }
    return count;
  };

  // ====== 启动 ======
  var rescanTimer = null;
  var rescanContTimer = null;

  // 惰性清理已脱离文档的 DOM 引用，避免 SPA 长时间运行累积 Detached DOM
  function pruneDetachedOrigins() {
    if (textOrigins) {
      textOrigins.forEach(function(_, node) {
        if (!node || !node.isConnected) textOrigins.delete(node);
      });
      // 动态抬高水位，避免大页面常驻连接节点 >2000 时每次 rescan 重复全量遍历
      pruneWatermark = Math.max(2000, textOrigins.size + 800);
    }
    if (attrOrigins) {
      attrOrigins.forEach(function(_, el) {
        if (!el || !el.isConnected) attrOrigins.delete(el);
      });
    }
  }

  // 定时重扫：纯 domDirty / 续扫游标驱动，页面无 DOM 变动时彻底零布局读取、零 TreeWalker 开销
  function rescan() {
    if (document.hidden) return;
    var routeChanged = syncRouteChange();
    var hudMissing = hudEnabled && (!hudHost || !hudHost.isConnected);
    if (hudMissing || routeChanged || domDirty) {
      ensureHudMounted();
    }
    var now = Date.now();
    var needPrune = (now - lastPruneAt) >= 30000 || (textOrigins && textOrigins.size > pruneWatermark && (now - lastPruneAt) >= 5000);
    if (needPrune && ((textOrigins && textOrigins.size > 0) || (attrOrigins && attrOrigins.size > 0))) {
      lastPruneAt = now;
      pruneDetachedOrigins();
    }
    if (window.__agy_zh_enabled === false) return;
    if (!document.body) return;
    if (!rescanWalker && !domDirty) return;
    domDirty = false;
    var deadline = now + CFG.budgetMs;
    if (!rescanWalker || !rescanWalker.currentNode || !rescanWalker.currentNode.isConnected) {
      rescanWalker = createPrunedWalker(document.body);
    }
    var n, retried = 0, scanned = 0, hitBudget = false;
    while ((n = rescanWalker.nextNode())) {
      if (++scanned > CFG.maxScanNodes) { hitBudget = true; break; }
      if ((scanned & 255) === 0 && Date.now() > deadline) {
        hitBudget = true;
        break;
      }
      if (n.nodeType === 1) {
        var beforeAttr = touchedAttr;
        processElementAttrs(n);
        if (touchedAttr > beforeAttr) retried++;
      } else {
        var beforeText = touchedText;
        processTextNode(n);
        if (touchedText > beforeText) retried++;
      }
    }
    if (hitBudget) {
      domDirty = true;  // 保留 rescanWalker 游标，短间隔续扫完本次兜底遍历
      if (!rescanContTimer && typeof setTimeout === 'function') {
        rescanContTimer = setTimeout(function() {
          rescanContTimer = null;
          rescan();
        }, 48);
      }
    } else {
      rescanWalker = null;
    }
    if (retried) syncStats();
  }

  function boot() {
    if (!document.body) { setTimeout(boot, 50); return; }
    observe();
    var startZh = window.__agy_zh_flag !== false;
    if (startZh) {
      walkAndTranslate(document.body);
    }
    cjkFixed = 0;
    if (INIT_HUD) initHud();
    syncStats();
    // 启动兜底重扫（每 4 秒检查一次，无 DOM 变动时直接跳过，零布局与遍历开销）
    if (rescanTimer && typeof clearInterval === 'function') clearInterval(rescanTimer);
    if (typeof setInterval === 'function') rescanTimer = setInterval(rescan, 4000);
    console.log('[汉化] observer_plus v' + ENGINE_VERSION + ' 已激活｜词条 ' + dictCount +
                '｜汉化 ' + startZh + '｜监测 ' + INIT_HUD);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

})(%%DICT%%);
