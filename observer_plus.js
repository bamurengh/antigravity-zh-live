/**
 * Antigravity 汉化 — DOM 实时翻译引擎与遥测 HUD（observer_plus.js）
 * 仅通过本机 CDP 注入，不修改 Antigravity 任何安装文件。
 */
(function(DICT) {
  'use strict';
  if (window.__agy_zh_injected) return;
  const prevZh = typeof window.__agy_zh_flag === 'boolean' ? window.__agy_zh_flag : null;
  try { window.__agy_zh_uninstall?.(); } catch {}
  window.__agy_zh_injected = true;
  if (!DICT || typeof DICT !== 'object') { window.__agy_zh_injected = false; return; }

  const ENGINE_VERSION = '1.0.0', CFG = %%CFG%%, INIT_ZH = CFG.initZh !== false, INIT_HUD = CFG.initHud !== false;
  const LIMITS = CFG.limits || { rules: [], defaultLimit: 1000000, presets: [0, 1000000, 512000, 272000, 256000, 200000] };
  const dict = Object.setPrototypeOf(DICT, null), dictCount = CFG.count || 0;
  let dictLower = null;
  const getLower = () => {
    if (!dictLower) {
      dictLower = Object.create(null);
      for (const k in dict) if (k.length >= 4 || k.includes(' ')) { const kl = k.toLowerCase(); if (dictLower[kl] === undefined) dictLower[kl] = dict[k]; }
    }
    return dictLower;
  };

  const TR_ATTRS = ['placeholder', 'title', 'aria-label', 'data-tooltip'];
  const ATTR_SEL = '[placeholder],[title],[aria-label],[data-tooltip]';
  const PRUNE_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'SVG', 'KBD', 'SAMP']);
  const SKIP_TAGS = new Set([...PRUNE_TAGS, 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION']);
  const INLINE_TAGS = new Set(['P', 'DIV', 'SPAN', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LABEL', 'LI']);
  const AMBIGUOUS = new Set(['No', 'Yes', 'On', 'Off', 'In', 'Or', 'To', 'You']);
  const ALPHA = /[A-Za-z]/;
  const LOWER_SLUG = /^[a-z0-9_-]+$/;
  const UNI_SP = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/;
  const UNI_SP_G = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g;
  const CODE_DATA = /^(?:[/*#.@~]|https?:\/\/|\d+(?:\.\d+)*$|[\w.+-]+@[\w.-]+$|[0-9a-f]{8}-[0-9a-f]{4}-|(?:function|var|let|const|import|export|class|def)\s|[\w.-]+\.(?:js|json|ts|tsx|css|md|py|html|ya?ml|toml)$|[a-z0-9_-]+\/[a-z0-9_.-]+$)/i;
  const CODE_SYN = /[{};=<>]/;
  const CODE_FN = /\b[a-z]+\([^)]*\)\s*\{/;
  const CJK_SP = /([\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g;
  const COMPACT_RE = /^(\d+)([smhdwy])$/;
  const UNITS = { s: '秒', m: '分钟', h: '小时', d: '天', w: '周', y: '年', mo: '个月' };
  const SHORT_U = { d: '天', h: '小时', m: '分', s: '秒' };
  const repTrim = (full, tr, rep) => full.length === tr.length
    ? rep
    : ((i => i === -1 ? full.replace(tr, rep) : full.slice(0, i) + rep + full.slice(i + tr.length))(full.indexOf(tr)));
  const lookup = w => dict[w] ?? getLower()[w.toLowerCase()] ?? w;
  const trDur = s => String(s)
    .replace(/\b(\d+)\s*(?:days?|d)\b/g, '$1 天')
    .replace(/\b(\d+)\s*(?:hours?|h)\b/g, '$1 小时')
    .replace(/\b(\d+)\s*(?:minutes?|mins?|m)\b/g, '$1 分钟')
    .replace(/\b(\d+)\s*(?:seconds?|secs?|s)\b/g, '$1 秒')
    .replace(/,\s*/g, ' ')
    .trim();
  const notSent = s => s.length <= 80 && !s.includes('\n') && !/\.(?:\s|$)/.test(s);
  const stripEnd = (t, s) => t.endsWith(s) && t.length > s.length ? t.slice(0, -s.length) : null;

  // 高频前缀直配表（免编译正则）+ 计数后缀表 + 同族无 ReDoS 正则
  const PREF = {
    'Filter skills and rules: ': '筛选技能与规则：@',
    'More actions for ': '$ 的更多操作',
    'More options for ': '$ 的更多选项',
    'Details for ': '$ 详情',
    'Global: Installed in ': '全局：安装于 $',
    'Available AI credits: ': '可用 AI 额度：$',
    'Resets in ': '~后重置',
    'Send feedback as ': '以 $ 身份发送反馈',
    'Add shortcut for ': '为「@」添加快捷键',
    'Agent permissions preset selector, current: ': '智能体权限预设选择器，当前：@',
    'Select project, current: ': '选择项目，当前：@',
    'Where the agent runs, current: ': '智能体运行位置，当前：@',
    'Branch, current: ': '分支，当前：$',
    'Conversation: ': '对话：$',
    'Project: ': '项目：$',
    'Requesting permission to ': '请求权限：$',
    'Wants to run: ': '请求运行：$',
    'Used MCP tool: ': '已使用 MCP 工具：$',
    'Used tool: ': '已使用工具：$',
    'Move to Group: ': '移动到分组：$',
    'Forked from ': '分叉自 $',
    'Pin Entire ': '置顶整个 @',
    'Plugins in ': '@ 中的插件',
    'See more in ': '在「@」中查看更多',
    'See less in ': '在「@」中收起',
    'Add & apply ': '添加并应用 $',
    'Enable & apply ': '启用并应用 $',
    'Cost summary: ': '费用摘要：$',
    'Failed to save settings: ': '保存设置失败：$',
    'Failed to save project settings: ': '保存项目设置失败：$',
    'Failed to load instances: ': '加载实例失败：$',
    'Account this MCP server uses: ': '此 MCP 服务器使用的账号：$',
    'Open Subagent: ': '打开子智能体：$',
    'Invoked subagent: ': '已调用子智能体：$',
    'Agent finished: ': '智能体已完成：$',
    'Remove context from ': '移除上下文：$',
    'The browser blocked the download of ': '浏览器已拦截 $ 的下载',
    'Last used ': '上次使用：~',
    'Saved Gemini API key ending in ': '已保存尾号为 $ 的 Gemini API 密钥',
    'Delete side question: ': '删除侧边问题：$',
    'Edit comment: ': '编辑批注：$',
    'Fix with Agent: ': '使用智能体修复：$',
    'Add network secret: ': '添加网络密钥：$',
    'Add environment variable: ': '添加环境变量：$',
    'Retry loading sign-in for ': '重试加载 $ 的登录',
    'Back to modes, choose model for ': '返回模式列表，为 @ 选择模型',
    'Error refreshing MCP servers: ': '刷新 MCP 服务器时出错：$',
    'Upload error: ': '上传错误：$',
    'Waiting for your input: ': '正在等待你的输入：$',
    'Waiting on ': '正在等待 $',
    'Connected to ': '已连接到 $',
    "Couldn't connect to ": '无法连接到 $',
    'Select model with ': '按 $ 选择模型',
    'Signed in: ': '已登录：$',
    'Sign in to ': '登录 $',
    'Your plan: ': t => (s => s ? `你的套餐：${s} · 试用版` : `你的套餐：${t}`)(stripEnd(t, ' · Trial')),
    'Select model, current: ': t => (s => s ? `选择模型，当前：${s}（适用于 /btw 及本轮之后发送的消息）` : `选择模型，当前：${t}`)(stripEnd(t, '. Applies to /btw and messages sent after this turn')),
    'Model: ': t => (s => s ? `模型：${s}（适用于 /btw 及本轮之后发送的消息）` : (notSent(t) ? `模型：${t}` : null))(stripEnd(t, '. Applies to /btw and messages sent after this turn')),
    'Mode: ': t => notSent(t) ? `模式：${lookup(t)}` : null,
    'Media (': t => (s => s && `媒体 (${s})`)(stripEnd(t, ')')),
    'Ran command: ': t => ((t.startsWith('`') && t.endsWith('`')) || /\(`[^`]+`\)$/.test(t)) ? `已运行命令：${t}` : null,
    'Snoozed "': t => t.endsWith('"') && t.length > 1 ? `已延后「${t.slice(0, -1)}」` : null,
    'Created automation "': t => t.endsWith('".') && t.length > 2 ? `已创建自动化任务「${t.slice(0, -2)}」。` : null,
    'Creating ': t => (t.endsWith('…') || t.endsWith('...')) ? `正在创建 ${t.replace(/(?:…|\.\.\.)$/, '')}…` : null,
    'Updated ': t => /^\d+:\d+$/.test(t) ? '更新于 ' + t : null,
    'Comment (': t => /^\d+\)$/.test(t) ? '批注 (' + t : null,
    'See all (': t => /^\d+\)$/.test(t) ? '查看全部 (' + t : null,
    'Show more (': t => /^\d+\)$/.test(t) ? '显示更多 (' + t : null,
    'Show submitted (': t => /^\d+\)$/.test(t) ? '显示已提交 (' + t : null,
    'Show in Sidebar (': t => /^\d+\/\d+\)$/.test(t) ? '在侧边栏显示 (' + t : null,
    'Add (': t => /^\d+\)$/.test(t) ? '添加 (' + t : null,
    'Unpair ': t => /^.+ \([^)]+\)$/.test(t) ? `取消配对 ${t}` : null,
    'Task "': t => /^[^"]+"$/.test(t) ? `任务「${t.slice(0, -1)}」` : null,
    'Start Best-of-': t => /^\d+$/.test(t) ? '开始 Best-of-' + t : null,
    'Nothing is running on port ': t => /^\d+$/.test(t) ? `端口 ${t} 上没有运行中的服务` : null,
    'Your quota for ': t => {
      const m = /^(.+) (?:(has been reached|will reset on (.+))\. Switch to another available model to continue|(has been reached)|resets (?:(at|on) )?(.+))\.$/.exec(t);
      if (!m) return null;
      const subj = m[1] === 'this model' ? '此模型的配额' : `你的 ${m[1]} 配额`;
      return m[3] ? `${subj}将于 ${m[3]} 重置，请切换至其他可用模型继续。`
        : (m[2] ? `${subj}已用尽，请切换至其他可用模型继续。`
          : (m[4] ? `${subj}已用尽。`
            : (m[5] ? `${subj}将于 ${m[6]} 重置。` : `${subj}将在 ${trDur(m[6])} 后重置。`)));
    },
  };
  for (const [k, suf, tpl] of [
    ['Search for "', '" in the Marketplace', '在插件市场中搜索「$」'],
    ['Reset ', ' to default', '将 @ 重置为默认'],
    ['Changes take effect after restarting ', '.', '重启 $ 后更改生效。'],
    ["Your plan's baseline quota will refresh on ", '.', '你的套餐基础配额将于 $ 刷新。'],
    ['Controls permissions for ', ' conversations.', '控制@对话的权限。'],
    ['Configure what the agent can do in local and ', ' conversations.', '配置智能体在本地和@对话中可执行的操作。'],
    ['Configure remote control, network secrets, environment variables, and runtime settings for your local and ', ' environments.', '为你的本地和@环境配置远程控制、网络密钥、环境变量及运行时设置。'],
    ['Recording shortcut for ', '. Press keys to bind, Enter to save, Escape to cancel.', '正在为「@」录制快捷键。按下按键以绑定，按 Enter 保存，按 Escape 取消。'],
    ['Switch environment (', ')', '切换环境（@）'],
    ['Permanently delete your ', ' conversations, projects, scheduled tasks, connected plugins and settings. Data in the desktop app and your Google account are not affected.', '永久删除你的@对话、项目、定时任务、已连接插件和设置。桌面应用和你的 Google 账号中的数据不受影响。'],
  ]) PREF[k] = t => { const s = stripEnd(t, suf); return s ? tpl.replace(/[$@]/, o => o === '@' ? lookup(s) : s) : null; };
  for (const [k, tpl] of Object.entries({
    'Editing ': '正在编辑 $',
    'Reading ': '正在读取 $',
    'Listing ': '正在列出 $',
    'Explored ': '已探索 $',
    'Move to ': '移动到 $',
    'Remove from ': '从 $ 移除',
    'Adding ': '正在添加 $',
    'Enabling ': '正在启用 $',
    'Applied ': '已应用 $',
  })) PREF[k] = t => notSent(t) ? tpl.replace('$', t) : null;
  const prefB = Object.create(null);
  for (const [k, v] of Object.entries(PREF)) (prefB[k.slice(0, 2)] ||= []).push([k, v]);

  const NUM_SUF = Object.assign(Object.create(null), {
    'file changed': '更改了 $ 个文件',
    'files changed': '更改了 $ 个文件',
    'tool enabled': '已启用 $ 个工具',
    'tools enabled': '已启用 $ 个工具',
    excluded: '已排除 $ 项',
    'task running': '$ 个任务运行中',
    'tasks running': '$ 个任务运行中',
    'active conversation': '$ 个活跃对话',
    'active conversations': '$ 个活跃对话',
    'archived conversation': '$ 个已归档对话',
    'archived conversations': '$ 个已归档对话',
    comment: '$ 条批注',
    comments: '$ 条批注',
    'hidden host': '$ 个隐藏主机',
    'hidden hosts': '$ 个隐藏主机',
    'MCP server failed to start': '$ 个 MCP 服务器启动失败',
    'MCP servers failed to start': '$ 个 MCP 服务器启动失败',
    Draft: '$ 份草稿',
    Drafts: '$ 份草稿',
    'File With Changes': '$ 个已更改文件',
    'Files With Changes': '$ 个已更改文件',
    'models selected': '已选择 $ 个模型',
    'item selected': '已选择 $ 项',
    'items selected': '已选择 $ 项',
    'tool excluded': '已排除 $ 个工具',
    'tools excluded': '已排除 $ 个工具',
    image: '$ 张图片',
    images: '$ 张图片',
    cookie: '$ 个 Cookie',
    cookies: '$ 个 Cookie',
    'lines added': '新增 $ 行',
    'lines removed': '移除 $ 行',
    'banked reset available': '$ 次储备重置可用',
    'banked resets available': '$ 次储备重置可用',
    'project invitation': '$ 个项目邀请',
    'project invitations': '$ 个项目邀请',
    'new team agent': '$ 个新团队智能体',
    'new team agents': '$ 个新团队智能体',
  });
  const VERB = { Thought: '思考了', Thinking: '正在思考', Worked: '工作了', Running: '已运行' };
  const NO_KIND = { plugins: '插件', apps: '应用', 'MCP servers': 'MCP 服务器' };
  const PATTERNS = [
    [/^You have used some of your (weekly|5-hour) limit, it will fully refresh in (.+)\.$/, m => `你已使用了部分${m[1] === 'weekly' ? '每周' : '五小时'}额度，将在 ${trDur(m[2])} 后完全刷新。`],
    [/^(Thought|Thinking|Worked|Running) for (\d+[dhms](?:\s*\d+[dhms])*)(?:\s*·\s*(.+))?$/, m => `${VERB[m[1]]} ${trDur(m[2])}${m[3] ? ' · ' + m[3] : ''}`],
    [/^Still thinking, (\d+) seconds?$/, '仍在思考，已耗时 $1 秒'],
    [/^(\d+)([dhm]) (\d+)([hms])$/, m => m[1] + SHORT_U[m[2]] + m[3] + SHORT_U[m[4]]],
    [/^(\d+)d (\d+)h (\d+)m left$/, '剩余 $1 天 $2 小时 $3 分钟'],
    [/^(\d+)h (\d+)m left$/, '剩余 $1 小时 $2 分钟'],
    [/^(\d+)(s|m|h|d|w|mo) ago$/, m => m[1] + UNITS[m[2]] + '前'],
    [/^(\d+)mo$/, '$1个月'],
    [/^(\d+) (.+)$/, m => NUM_SUF[m[2]] ? NUM_SUF[m[2]].replace('$', m[1]) : (m[2].endsWith('working quietly in the background. Anything that needs your input will show up here.') && /^agents? /.test(m[2]) ? `${m[1]} 个智能体正在后台静默运行，需要你输入时将在此显示。` : null)],
    [/^Ran (\d+) commands?$/, '运行了 $1 条命令'],
    [/^Explored (\d+) (tasks?|files?)$/, m => `${m[2][0] === 't' ? '探索了' : '浏览了'} ${m[1]} 个${m[2][0] === 't' ? '任务' : '文件'}`],
    [/^Show (\d+) (breakdowns?|earlier steps?|more subagents?|more)$/, m => m[2][0] === 'b' ? `显示 ${m[1]} 项明细` : (m[2][0] === 'e' ? `显示更早的 ${m[1]} 个步骤` : (m[2].includes('sub') ? `显示更多 ${m[1]} 个子智能体` : `显示更多 ${m[1]} 项`))],
    [/^See (\d+) more( plugins?)?$/, m => `查看更多 ${m[1]} ${m[2] ? '个插件' : '项'}`],
    [/^Context window (?:about )?(\d+(?:\.\d+)?)% full(, compacted since the last response)?$/, m => `上下文窗口已用${m[2] ? '约 ' : ' '}${m[1]}%${m[2] ? '（上次回复后已压缩）' : ''}`],
    [/^(\d+(?:\.\d+)?)% of the context window used$/, '已使用 $1% 的上下文窗口'],
    [/^(\d+(?:\.\d+)?)% (used|left)$/, m => `${m[2] === 'used' ? '已使用' : '剩余'} ${m[1]}%`],
    [/^([\d.,]+[KM]?)\s+of\s+([\d.,]+[KM]?)\s+tokens$/i, '已用 $1 / $2 tokens'],
    [/^Use banked reset \((\d+) left\)$/, '使用储备重置（剩余 $1 次）'],
    [/^Individual quota reached\. [^\n]{1,120} Resets in (.+)\.$/, '个人配额已用尽。请升级订阅以提高额度。将在 ~1 后重置。'],
    [/^You need (.+) AI Credits to send messages\. To continue using (.+) now, purchase more AI Credits\.$/, '需要 $1 AI 额度才能发送消息。如需立即继续使用 $2，请购买更多 AI 额度。'],
    [/^Available on paid (.+) plans?\. Not included with your current plan\.$/, '仅限付费 $1 套餐使用，当前套餐未包含。'],
    [/^(Plan, )?(\d+) of (\d+) steps done$/, m => `${m[1] ? '计划，' : ''}已完成 ${m[2]}/${m[3]} 步`],
    [/^(\d+)\/(\d+) steps$/, '$1/$2 步'],
    [/^(Go to turn|Turn|Step) (\d+)(?: of (\d+))?$/, m => `${m[1] === 'Go to turn' ? '跳转到第 ' : '第 '}${m[2]}${m[3] ? ' / ' + m[3] : ''} ${m[1] === 'Step' ? '步' : '轮'}`],
    [/^(No more|Load) older messages, showing (\d+) of (\d+)$/, m => `${m[1] === 'Load' ? '加载更早的消息' : '没有更早的消息了'}，已显示 ${m[2]}/${m[3]}`],
    [/^Welcome back, (.+)\. Where should we pick up\?$/, '欢迎回来，$1。我们从哪里继续？'],
    [/^Welcome to (.+)!$/, '欢迎使用 $1！'],
    [/^Hey (.+), what should we build today\?$/, '你好 $1，今天我们来构建些什么？'],
    [/^(Hello, |Hey )(.+)!$/, '你好，$2！'],
    [/^(Remove shortcut|Shortcut) (.+) for (.+)$/, m => m[1][0] === 'R' ? `移除「${lookup(m[3])}」的快捷键 ${m[2]}` : `「${lookup(m[3])}」的快捷键 ${m[2]}`],
    [/^Agent permissions preset: ([^,]+), (.+)$/, '智能体权限预设：@1，@2'],
    [/^Resume (\d+) comment drafts?$/, '继续编辑 $1 条批注草稿'],
    [/^Compare responses from (\d+) models side-by-side to find the best result\.$/, '并排对比 $1 个模型的回复，选出最佳结果。'],
    [/^Waiting for command completion \(up to (\d+) seconds?\)$/, '等待命令执行完成（最多 $1 秒）'],
    [/^Waiting for (\d+) timers?$/, '等待 $1 个定时器'],
    [/^Model unavailable, retrying(?: in (\d+)s)?(.*)$/, m => m[1] ? `模型暂不可用，${m[1]} 秒后重试${m[2]}` : `模型暂不可用，正在重试${m[2]}`],
    [/^Retrying transcription \(attempt (\d+)\)(?:…|\.\.\.)$/, '正在重试转录（第 $1 次）…'],
    [/^(Typing|Typed) '(.+)' in Browser$/, m => `${m[1] === 'Typing' ? '正在' : '已在'}浏览器中输入 '${m[2]}'`],
    [/^(Generating|Generated|Generate) with (.+) \ud83c\udf4c$/, m => `${{ Generating: '正在使用 ', Generated: '已使用 ', Generate: '使用 ' }[m[1]]}${m[2]} 生成 🍌`],
    [/^No (plugins|apps|MCP servers) found for "(.+)"\.?$/, m => `未找到与「${m[2]}」相关的${NO_KIND[m[1]]}${m[0].endsWith('.') ? '。' : ''}`],
    [/^No connectors match [“"](.+)[”"]$/, '没有匹配「$1」的连接器'],
    [/^(Unfold|Fold) lines (\d+)-(\d+)$/, m => `${m[1] === 'Fold' ? '折叠' : '展开'}第 ${m[2]}-${m[3]} 行`],
    [/^Showing (first|latest) (\d+) (references|browser steps)$/, m => `显示${m[1] === 'first' ? '前' : '最近'} ${m[2]} 个${m[3] === 'references' ? '引用' : '浏览器步骤'}`],
    [/^(Turn|Tot): (\d+)\/(\d+)$/, m => `${m[1] === 'Turn' ? '本轮' : '总计'}：${m[2]}/${m[3]}`],
    [/^(Minimum|Maximum) (length|value) is (\d+)$/, m => `${m[1] === 'Minimum' ? '最小' : '最大'}${m[2] === 'length' ? '长度' : '值'}为 ${m[3]}`],
    [/^Select at (least|most) (\d+) items?$/, m => `${m[1] === 'least' ? '请至少选择' : '最多只能选择'} ${m[2]} 项`],
    [/^This ([^\s]+) overrides your global permission settings\.$/, '此@1覆盖了你的全局权限设置。'],
    [/^Downloads, (\d+)% complete$/, '下载中，已完成 $1%'],
    [/^Message queued\. (\d+) messages? in queue\.$/, '消息已排队，队列中共有 $1 条消息。'],
    [/^Marked (\d+) conversations? as read$/, '已将 $1 个对话标记为已读'],
    [/^Sort and filter conversations \((\d+) active\)$/, '排序和筛选对话（已启用 $1 项）'],
    [/^Zoom (\d+)%, reset to fit$/, '缩放 $1%，重置为适应窗口'],
    [/^(Today|Yesterday) (\d+:\d+(?:\s*[AP]M)?)$/, m => `${m[1] === 'Today' ? '今天' : '昨天'} ${m[2]}`],
    [/^(No cookies found|Could not import cookies) for (.+)(\.)?$/, m => m[1][0] === 'N' ? `未在 Chrome 中找到 ${m[2].replace(/ in Chrome$/, '')} 的 Cookie。` : `无法导入 ${m[2]} 的 Cookie。`],
    [/^You have (a|\d+) conversations? in progress\. Updating will (?:cancel them and you'll need to manually restart them|interrupt (?:it|them), and (?:it|they) will automatically resume once the update completes)\.$/, m => { const n = m[1] === 'a' ? '1' : m[1]; return m[0].includes('automatically resume') ? `当前有 ${n} 个对话正在进行中。更新将中断${n === '1' ? '该' : '这些'}对话，并在更新完成后自动恢复。` : `当前有 ${n} 个对话正在进行中。更新将取消这些对话，之后需手动重启。`; }],
    [/^Message pending\. (\d+) messages? pending\. Waiting for agent to stop\.$/, '消息待发送。共有 $1 条待发送消息，正在等待智能体停止。'],
    [/^Updated (\d+) plugins?$/, '已更新 $1 个插件'],
    [/^Updated (.+); paused to review changes$/, '已更新「$1」；已暂停以供审查更改'],
    [/^Stop (\d+) selected$/, '停止所选的 $1 项'],
    [/^Show (\d+) more \((\d+) remaining\)$/, '再显示 $1 项（剩余 $2 项）'],
    [/^\+(\d+) more \(Show all\)$/, '还有 $1 项（显示全部）'],
    [/^Connected (\d+) (mins?|hrs?) ago$/, m => `${m[1]} ${m[2][0] === 'h' ? '小时' : '分钟'}前连接`],
    [/^Imported (\d+) items? into Antigravity\.$/, '已将 $1 项内容导入 Antigravity。'],
    [/^Imported (\d+) cookies?(?: for (.+))? from Chrome (.+)\.$/, m => m[2] ? `已从 Chrome ${m[3]} 为 ${m[2]} 导入 ${m[1]} 个 Cookie。` : `已从 Chrome ${m[3]} 导入 ${m[1]} 个 Cookie。`],
    [/^Using (browser|computer)(?: · (.+?))?(?: \((\d+)s\))?(…)?$/, m => { const k = m[1] === 'browser' ? '正在使用浏览器' : '正在使用电脑'; const mid = m[2] ? ' · ' + m[2].replace(/\bThinking\b/g, '思考中') : ''; const sec = m[3] ? `（${m[3]} 秒）` : ''; return `${k}${mid}${sec}${m[4] || ''}`; }],
    [/^(File|Folder) "([^"]+)" (exceeds the 256 KiB per-file limit|exceeds the 100-file limit|must contain a SKILL\.md file at its root)\.$/, m => `${m[1] === 'File' ? '文件' : '文件夹'}「${m[2]}」${m[3].includes('256') ? '超过单文件 256 KiB 上限。' : (m[3].includes('100') ? '超过 100 个文件上限。' : '根目录必须包含 SKILL.md 文件。')}`],
    [/^Configure global network secrets (and environment variables )?for your (.+) environments\.$/, m => `为你的${lookup(m[2])}环境配置全局网络密钥${m[1] ? '和环境变量' : ''}。`],
    [/^Delete (?:all|All) (.+) (?:data|Data\?)$/, m => `删除所有${lookup(m[1])}数据${m[0].endsWith('?') ? '？' : ''}`],
    [/^Install or enable the Google Drive plugin in Customizations to search files with @drive:/, '在自定义中安装或启用 Google Drive 插件，即可通过 @drive: 搜索文件或粘贴链接。'],
    [/^(\(Preview & Quota Heavy\) )?Run a swarm: several agents working in parallel on one task/, m => `${m[1] ? '（预览版·较耗配额）' : ''}启动蜂群协作：多个智能体在各自工作区中并行处理同一任务。`],
    [/^Interactive guide to design and create a scheduled background automation\./, '交互式引导设计并创建后台定时自动化任务。'],
  ];

  const pat1 = Object.create(null), patNum = [], patAny = [];
  for (const it of PATTERNS) {
    const s = it[0].source;
    if (/^\^\((?:\\d|\[\\d)/.test(s)) patNum.push(it);
    else if (!it[0].ignoreCase && /^\^[A-Za-z]/.test(s)) (pat1[s[1]] ||= []).push(it);
    else if (!it[0].ignoreCase && /^\^\([A-Za-z][^)?*]+\|[A-Za-z][^)?*]+\)(?![?*])/.test(s)) for (const w of s.slice(2, s.indexOf(')')).split('|')) (pat1[w[0]] ||= []).push(it);
    else patAny.push(it);
  }
  const runRule = (it, t) => { const m = it[0].exec(t); return !m ? null : (typeof it[1] === 'function' ? it[1](m) : it[1].replace(/([$@~])([1-9])/g, (_, o, i) => o === '@' ? lookup(m[+i]) : (o === '~' ? trDur(m[+i]) : (m[+i] || '')))); };
  const tryPattern = t => {
    const pl = prefB[t.slice(0, 2)];
    if (pl) for (const [p, fn] of pl) if (t.startsWith(p) && t.length > p.length) { const tail = t.slice(p.length), r = typeof fn === 'function' ? fn(tail) : fn.replace(/[$@~]/, o => o === '@' ? lookup(tail) : (o === '~' ? trDur(tail) : tail)); if (r !== null) return r; }
    const c0 = t.charCodeAt(0), list = (c0 >= 48 && c0 <= 57) || c0 === 46 ? patNum : pat1[t[0]];
    if (list) for (const it of list) { const r = runRule(it, t); if (r !== null) return r; }
    for (const it of patAny) { const r = runRule(it, t); if (r !== null) return r; }
    return null;
  };
  const translatePhrase = src => {
    const re = /[A-Za-z][A-Za-z'’.\-]*/g; let m, last = 0, out = '', hit = false;
    while ((m = re.exec(src)) !== null) {
      let rep = dict[m[0]];
      if (rep === undefined) {
        if (!/['’.\-]/.test(m[0])) return null;
        let built = ''; for (const p of m[0].split(/(['’.\-]+)/)) if (p) { if (!ALPHA.test(p)) built += p; else if (dict[p] === undefined) return null; else built += dict[p]; }
        rep = built;
      }
      hit = true; const sep = src.slice(last, m.index);
      out = (out && /^\s*$/.test(sep) && /[\u4e00-\u9fa5\d]$/.test(out) && /^[\u4e00-\u9fa5\d]/.test(rep)) ? out.trimEnd() + rep : out + sep + rep;
      last = re.lastIndex;
    }
    return hit ? (out + src.slice(last)).replace(CJK_SP, '$1').trim() : null;
  };
  const tCache = new Map(), putC = (k, v) => { if (k.length <= 256) { if (tCache.size >= 2048) tCache.clear(); tCache.set(k, v); } return v; };
  const matchExact = tr => dict[tr] ?? (((tr.length >= 4 || tr.includes(' ')) && !LOWER_SLUG.test(tr)) ? getLower()[tr.toLowerCase()] : undefined);
  function tryTranslate(text) {
    if (!text) return null;
    const raw = String(text); if (raw.length < 2 || raw.length > 520) return null;
    const hit = tCache.get(raw); if (hit !== undefined) return hit;
    if (!ALPHA.test(raw)) return null;
    const norm = UNI_SP.test(raw) ? raw.replace(UNI_SP_G, ' ') : raw, tr = norm.trim();
    if (tr.length < 2) return putC(raw, null);
    const ex = matchExact(tr); if (ex !== undefined) return putC(raw, repTrim(norm, tr, ex));
    if (tr.length > 240 || CODE_DATA.test(tr) || (tr.length > 20 && CODE_SYN.test(tr)) || (tr.includes('{') && CODE_FN.test(tr))) return putC(raw, null);
    const pat = tryPattern(tr);
    return putC(raw, pat !== null ? repTrim(norm, tr, pat) : (tr.length <= 120 ? translatePhrase(norm) : null));
  }

  // ====== 统一 DOM 翻译引擎（单一可中断游标队列 + 零轮询）======
  let doneT = new WeakMap(), doneA = new WeakMap(), activeTask = null, sched = false, restoring = false, uninst = false, bootT = null;
  const origT = new Map(), origA = new Map(), queue = new Set(); let tText = 0, tAttr = 0, restored = 0;
  const isSkip = (el, all) => el?.nodeType === 1 && (el.id === '__agy_metrics_host' || (all ? SKIP_TAGS : PRUNE_TAGS).has(el.tagName) || (all && !!el.isContentEditable) || (el.className && typeof el.className === 'string' && el.className.includes('language-')));
  const hasAnc = (el, stop, fn) => { for (let p = el; p && p !== stop && p.nodeType === 1; p = p.parentElement) if (fn(p)) return true; return false; };
  const prunedAnc = (el, stop) => hasAnc(el, stop, p => isSkip(p, false));
  const skipPar = el => !el || isSkip(el, true) || hasAnc(el.parentElement, null, p => isSkip(p, false) || p.tagName === 'TEXTAREA' || p.isContentEditable);
  const nextDom = (c, root, skip) => { if (!skip && c.firstChild) return c.firstChild; while (c && c !== root) { if (c.nextSibling) return c.nextSibling; c = c.parentNode; } return null; };
  const setText = (node, cur, res) => { if (res !== null && res !== cur) { origT.set(node, { o: cur, t: res }); node.nodeValue = res; doneT.set(node, res); tText++; } else { origT.delete(node); doneT.set(node, cur); } };

  function trySplit(el, ver) {
    if (!el || el.nodeType !== 1 || !INLINE_TAGS.has(el.tagName) || !el.childNodes || el.childNodes.length < 2 || el.childNodes.length > 6) return false;
    const tns = []; for (const c of el.childNodes) { if (c.nodeType === 3) tns.push(c); else if (c.nodeType !== 8) return false; }
    if (tns.length < 2 || (!ver && skipPar(el))) return false;
    const origs = []; let comb = '';
    for (const tn of tns) { let s = tn.nodeValue || ''; const r = origT.get(tn); if (r && r.t === s) s = r.o; origs.push(s); comb += s; }
    const tr = comb.replace(UNI_SP_G, ' ').replace(/\s+/g, ' ').trim();
    if (!tr || tr.length > 180 || !/[A-Za-z]{2,}/.test(tr)) return false;
    const res = matchExact(tr) ?? tryPattern(tr);
    if (!res || res === tr || hasAnc(el, null, p => p.getAttribute?.('data-testid') === 'model-selector-trigger')) return false;
    for (let k = 0; k < tns.length; k++) { const nv = k ? '' : res; origT.set(tns[k], { o: origs[k], t: nv }); tns[k].nodeValue = nv; doneT.set(tns[k], nv); }
    tText++; return true;
  }
  function processText(node, ver) {
    if (!node || node.nodeType !== 3) return;
    const cur = node.nodeValue || ''; if (doneT.get(node) === cur) return;
    const par = node.parentElement;
    if (cur.length > 5 && (!par || par.childNodes.length <= 1) && (ver || !skipPar(par))) { const hit = tCache.get(cur); if (hit !== undefined) { setText(node, cur, hit); return; } }
    if (cur.length < 2 || !ALPHA.test(cur)) { if (par && par.childNodes.length > 1 && (doneT.has(node) || origT.has(node)) && trySplit(par, ver)) return; setText(node, cur, null); return; }
    if (!ver && skipPar(par)) { doneT.set(node, cur); return; }
    if (par && par.childNodes.length > 1 && trySplit(par, ver)) return;
    const tr = cur.trim();
    if (tr.length <= 3 && AMBIGUOUS.has(tr) && ((par && par.childNodes.length > 1) || cur !== tr)) { setText(node, cur, null); return; }
    let res = tryTranslate(cur);
    if (res === null && tr.length >= 2 && tr.length <= 5 && par) {
      const m = COMPACT_RE.exec(tr);
      if (m && (par.tagName === 'TIME' || par.closest?.('aside,nav,[data-sidebar],[class*="sidebar"]') || (par.tagName === 'SPAN' && par.getBoundingClientRect && (r => r.width > 0 && r.width < 60 && r.left > 0 && r.right < 320)(par.getBoundingClientRect())))) res = repTrim(cur, tr, m[1] + UNITS[m[2]]);
    }
    if (par && tr === 'Free' && res === null && par.closest?.('[data-testid="context-usage-panel"]')) res = cur.replace('Free', '剩余');
    else if (par && tr === 'New' && res === '新建' && par.tagName !== 'BUTTON' && !(par.textContent || '').includes('+') && !(par.parentElement?.textContent || '').includes('+')) {
      const row = par.closest?.('button,li,[role="menuitem"],[role="option"],[role="listbox"],[role="menu"]');
      if (row && ((row.textContent || '').trim().length > 8 || row.getAttribute('role'))) res = cur.replace('New', '新');
    }
    setText(node, cur, res);
  }
  function processAttrs(el, ver) {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    if (el.hasAttributes && !el.hasAttributes()) { doneA.delete(el); origA.delete(el); return; }
    let st = doneA.get(el), om = origA.get(el), hits = null;
    for (const k of TR_ATTRS) {
      const raw = el.getAttribute(k), tr = raw ? raw.trim() : '';
      if (tr.length < 2) { st?.delete(k); om?.delete(k); continue; }
      if (st?.get(k) !== tr) (hits ||= []).push([k, raw, tr]);
    }
    if (!hits || (!ver && prunedAnc(el, null))) return;
    if (!st) doneA.set(el, (st = new Map()));
    for (const [k, raw, tr] of hits) {
      const nt = tryTranslate(raw)?.trim() ?? null;
      if (!nt || nt === tr) { st.set(k, tr); om?.delete(k); continue; }
      if (!om) origA.set(el, (om = new Map()));
      om.set(k, { o: raw, t: nt }); st.set(k, nt); el.setAttribute(k, nt); tAttr++;
    }
  }
  function walkRoot(rootOrTask, dl) {
    let task = rootOrTask?.root ? rootOrTask : null;
    if (!task) {
      const root = rootOrTask;
      if (!root || root.isConnected === false) return null;
      if (root.nodeType === 3) { processText(root, false); return null; }
      if ((root.nodeType !== 1 && root.nodeType !== 11) || (root.nodeType === 1 && prunedAnc(root, null))) return null;
      if (root.nodeType === 1) processAttrs(root, true);
      if (root.querySelectorAll && (!root.children || root.children.length > 0)) for (const el of root.querySelectorAll(ATTR_SEL)) if (!prunedAnc(el, root)) processAttrs(el, true);
      if (root.nodeType === 1 && skipPar(root)) return null;
      task = { root, cur: root.firstChild, n: 0 };
    }
    let { root, cur } = task; if (cur && root.contains && !root.contains(cur)) return null;
    while (cur) {
      if (window.__agy_zh_enabled === false || cur.isConnected === false) return null;
      cur = cur.nodeType === 3 ? (processText(cur, true), nextDom(cur, root, true)) : nextDom(cur, root, cur.nodeType !== 1 || isSkip(cur, true));
      if (++task.n >= 80000) return null;
      if (dl && (task.n & 127) === 0 && Date.now() > dl) { task.cur = cur; return task; }
    }
    return null;
  }
  const schedFlush = () => { if (!sched) { sched = true; (!document.hidden && typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f => typeof setTimeout === 'function' ? setTimeout(f, 16) : f))(() => {
    sched = false; const dl = Date.now() + 12;
    while (window.__agy_zh_enabled !== false) {
      if (!activeTask) { const n = queue.values().next().value; if (!n) break; queue.delete(n); activeTask = walkRoot(n, dl); }
      else activeTask = walkRoot(activeTask, dl);
      if (activeTask || (Date.now() > dl && queue.size)) { schedFlush(); syncStats(); return; }
    }
    if (origT.size > 3000) { for (const n of origT.keys()) if (!n.isConnected) origT.delete(n); for (const e of origA.keys()) if (!e.isConnected) origA.delete(e); }
    syncStats();
  }); } };
  const enqueue = n => { if (n && !queue.has(n) && (!n.parentNode || !queue.has(n.parentNode))) { queue.add(n); schedFlush(); } };
  const restoreEn = () => {
    let n = 0;
    for (const [nd, r] of origT) if (nd.isConnected && nd.nodeValue === r.t && r.o !== r.t) { nd.nodeValue = r.o; n++; }
    for (const [el, map] of origA) if (el.isConnected) for (const [k, r] of map) { const c = el.getAttribute(k); if (c !== null && c.trim() === r.t && c !== r.o) { el.setAttribute(k, r.o); n++; } }
    origT.clear(); origA.clear(); return n;
  };
  const stats = { engine: 'observer_plus', version: ENGINE_VERSION, dictSig: CFG.dictSig || '', dictSize: dictCount, textNodesTranslated: 0, attrsTranslated: 0, textRestored: 0, pending: 0, enabled: true, hud: INIT_HUD };
  const syncStats = () => { Object.assign(stats, { textNodesTranslated: tText, attrsTranslated: tAttr, textRestored: restored, pending: queue.size + (activeTask ? 1 : 0), enabled: window.__agy_zh_enabled !== false }); window.__agy_zh_stats = stats; };

  // ====== 安全 Shadow DOM 遥测 HUD（全字段防 XSS，零数组分配流式测速，空闲 0 唤醒）======
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fTok = n => (n == null || !Number.isFinite(+n)) ? '-' : (+n >= 1e6 ? (+n / 1e6).toFixed(+n % 1e6 ? 2 : 0) + 'M' : (+n >= 1e3 ? (+n / 1e3).toFixed(1) + 'K' : String(Math.round(+n))));
  const fNum = n => (n == null || !Number.isFinite(+n)) ? '-' : String(Math.round(+n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const hud = { on: INIT_HUD, host: null, wrap: null, e: null, pl: null, rid: undefined, exp: false, sExp: false, cap: 0, cw: 0, sty: 'full', anc: null, row: null, bar: null, ro: null, obsW: 0, mode: '', fitSig: '', rRaf: 0, sT: null, dT: null, lens: new WeakMap(), winT0: 0, winTok: 0, lastAt: 0, ema: null, live: null, wk: false, pk: '', ls: [], op: null, or: null };
  const ROUTE_RE = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i, PERM_RE = /while the agent is running|智能体(?:运行期间|正在运行时)/i, MODEL_RE = /^(Select model|Select a model|Change model|Model Selection|Model:|选择模型|切换模型|模型：)/i;
  const parseCtxW = s => { const m = /^\s*(\d+(?:\.\d+)?)\s*([kKmM])?\s*$/.exec(String(s || '')); if (!m) return 0; const n = +m[1] * (m[2] ? (m[2].toLowerCase() === 'm' ? 1e6 : 1e3) : 1); return Number.isFinite(n) && n >= 10000 && n <= 1e8 ? Math.round(n) : 0; };
  const SKIP_HUD = '#__agy_metrics_host,aside,nav,[role="dialog"],[role="menu"],[role="listbox"],[data-sidebar-row-id]';
  const clrStream = () => { hud.winT0 = hud.winTok = hud.lastAt = 0; hud.live = hud.ema = null; hud.wk = false; };
  const syncRid = () => { const r = ROUTE_RE.exec(String(location.pathname || ''))?.[1].toLowerCase() ?? null; if (r === hud.rid) return false; hud.rid = r; clrStream(); return true; };
  const isVis = el => !!el?.isConnected && !el.closest?.(SKIP_HUD) && (!el.getBoundingClientRect || (el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0));
  const detWork = () => {
    let ctrl = false;
    for (const b of document.querySelectorAll('[data-testid="input-cancel-button"]')) if (isVis(b)) return 'working';
    for (const b of document.querySelectorAll('[data-testid="permissions-selector-trigger"]')) if (isVis(b)) { ctrl = true; if (b.disabled || b.getAttribute('aria-disabled') === 'true' || PERM_RE.test(b.getAttribute('aria-label') || '')) return 'working'; }
    return ctrl ? 'idle' : 'unknown';
  };
  const isWk = m => { const s = detWork(); return s === 'working' ? true : (s === 'idle' ? false : !!m?.isWorking); };
  const pickConv = () => (hud.rid && hud.pl?.primary?.convId?.toLowerCase() === hud.rid) ? hud.pl.primary : null;
  const startS = () => { if (!hud.sT && typeof setInterval === 'function') hud.sT = setInterval(tickS, 250); }, stopS = () => { if (hud.sT) { clearInterval(hud.sT); hud.sT = null; } };

  function recStream(mu, now) {
    let tok = 0;
    const add = (nd, s) => {
      const box = nd.nodeType === 1 ? nd : nd.parentElement;
      if (!s || s.length >= 800 || !box || box.isContentEditable || box.closest?.(SKIP_HUD + ',textarea,input,[data-sidebar],[class*="sidebar"]')) return;
      const pv = nd.nodeType === 3 ? (hud.lens.get(nd) || 0) : 0; if (nd.nodeType === 3) hud.lens.set(nd, s.length);
      if (s.length > pv && s.length - pv < 800) { let c = 0, t = s.slice(pv); for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) >= 0x4e00 && t.charCodeAt(i) <= 0x9fa5) c++; tok += c * 0.67 + (t.length - c) * 0.25; }
    };
    if (mu.type === 'characterData' && mu.target?.nodeType === 3 && doneT.get(mu.target) !== mu.target.nodeValue) add(mu.target, mu.target.nodeValue || '');
    else if (mu.type === 'childList') for (const nd of mu.addedNodes) if (nd && nd.id !== '__agy_metrics_host' && !(nd.nodeType === 1 && nd.childNodes.length > 4)) add(nd, nd.nodeType === 3 ? (nd.nodeValue || '') : (nd.textContent || ''));
    if (tok > 0) { if (!hud.winT0) hud.winT0 = now; hud.winTok += tok; hud.lastAt = now; startS(); }
  }
  function tickS() {
    if (document.hidden) return;
    const rc = syncRid(), now = Date.now(), wk = isWk(pickConv()), sc = hud.wk !== wk;
    if (sc) { clrStream(); hud.wk = wk; }
    if (rc || sc) renderHud();
    if (!hud.winT0 || now - hud.lastAt > 2000) { if (hud.live !== null) { hud.winT0 = hud.winTok = 0; hud.live = hud.ema = null; renderHud(); } if (!wk) stopS(); return; }
    const span = (now - hud.winT0) / 1000;
    if (span >= 0.25 && hud.winTok > 0) {
      const raw = Math.max(1, hud.winTok / span); hud.ema = hud.ema ? 0.6 * hud.ema + 0.4 * raw : raw; hud.live = Math.max(1, Math.round(hud.ema));
      if (span >= 2.0) { hud.winT0 = now - 1000; hud.winTok *= 0.5; }
      renderHud();
    }
  }
  const posPop = () => {
    if (!hud.exp || !hud.e || !hud.host?.getBoundingClientRect) return;
    const r = hud.host.getBoundingClientRect(), p = hud.e.pop;
    p.style.left = Math.round(Math.max(8, Math.min(r.left, (window.innerWidth || 1200) - 352))) + 'px';
    if (r.top < 320) { p.style.bottom = 'auto'; p.style.top = Math.round(r.bottom + 8) + 'px'; } else { p.style.top = 'auto'; p.style.bottom = Math.round((window.innerHeight || 800) - r.top + 8) + 'px'; }
  };
  const stopRo = () => { try { hud.ro?.disconnect?.(); } catch {} hud.ro = null; if (hud.rRaf) { (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout)(hud.rRaf); hud.rRaf = 0; } };
  const CSS = `
    :host{display:inline-flex;min-width:0;max-width:100%;overflow:hidden}
    .w{--fg:rgba(226,232,240,.78);--hfg:#f8fafc;--hbg:rgba(148,163,184,.12);--pbg:rgba(20,23,31,.96);--pfg:#e5e7eb;--pbd:rgba(255,255,255,.1);--cbg:rgba(255,255,255,.03);--abg:#f3f4f6;--afg:#111827;--c1:#3b82f6;--c2:rgba(96,165,250,.52);--c3:rgba(148,163,184,.58);position:relative;display:inline-flex;align-items:center;height:28px;min-width:0;max-width:100%;overflow:hidden;font-size:12px;line-height:16px;color:var(--agy-hud-fg,var(--fg))}
    .w.light{--fg:rgba(30,41,59,.75);--hfg:#0f172a;--hbg:rgba(15,23,42,.06);--pbg:rgba(255,255,255,.98);--pfg:#111827;--pbd:rgba(15,23,42,.11);--cbg:#f8fafc;--abg:#111827;--afg:#fff;--c1:#2563eb;--c2:#93c5fd;--c3:#cbd5e1}
    .chip{display:inline-flex;align-items:center;gap:5px;padding:0 7px;height:28px;flex:0 0 auto;border:none;outline:none;border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer;white-space:nowrap}
    .chip:hover,.w.exp .chip{background:var(--hbg);color:var(--hfg)}
    .num{font-variant-numeric:tabular-nums}
    .md{opacity:.38;padding:0 1px}
    .dot{width:6px;height:6px;border-radius:50%;display:none;flex-shrink:0}
    .dot.live{display:inline-block;background:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.22);animation:p 1.4s ease-in-out infinite}
    @keyframes p{0%,100%{opacity:1}50%{opacity:.4}}
    .pop{display:none;position:fixed;width:340px;padding:10px 12px;border-radius:11px;background:var(--pbg);backdrop-filter:blur(18px);border:1px solid var(--pbd);box-shadow:0 12px 32px rgba(0,0,0,.35);z-index:2147483000;color:var(--pfg);font-family:inherit}
    .w.exp .pop{display:block}
    .hd,.row,.cap,.shd{display:flex;justify-content:space-between;align-items:center}
    .hd{gap:8px;margin-bottom:8px}
    .hl{min-width:0;font-weight:600;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .hr,.cg{display:flex;align-items:center;gap:4px;flex-shrink:0}
    .seg{display:inline-flex;padding:1px;border-radius:999px;border:1px solid var(--pbd);background:var(--cbg)}
    .sb,.cb,.zt,.st-btn,.cmp{border:none;background:transparent;color:inherit;cursor:pointer;font:inherit}
    .sb{opacity:.68;border-radius:999px;padding:1px 6px;font-size:9.5px}
    .sb.on,.cb.on{opacity:1;background:var(--abg);color:var(--afg);font-weight:600}
    .zt{border:1px solid var(--pbd);border-radius:999px;padding:1px 7px;font-size:10px;opacity:.85}
    .zt.en{border-color:rgba(245,158,11,.45);color:#f59e0b;opacity:1}
    .tag{display:inline-flex;align-items:center;gap:4px;font-size:10px;padding:2px 7px;border-radius:999px;background:var(--hbg);opacity:.8}
    .tag.live{background:rgba(59,130,246,.15);color:#60a5fa;opacity:1}
    .box{padding:8px 9px;border-radius:8px;background:var(--cbg);border:1px solid var(--pbd);margin-bottom:8px}
    .row{font-size:11px;margin-bottom:5px}
    .trk{display:flex;height:5px;border-radius:999px;background:var(--hbg);overflow:hidden;margin-bottom:6px;gap:1px}
    .trk i{height:100%}
    .s1{background:var(--c1)}.s2{background:var(--c2)}.s3{background:var(--c3)}
    .trk.warn .s1{background:#f59e0b}.trk.danger .s1{background:#ef4444}
    .leg{display:flex;flex-wrap:wrap;gap:9px;font-size:10px;opacity:.72;margin-bottom:6px}
    .leg i{width:6px;height:6px;border-radius:50%;display:inline-block;margin-right:4px}
    .cap{font-size:10px;padding-top:5px;border-top:1px solid var(--pbd)}
    .cb{opacity:.72;border-radius:5px;padding:1.5px 5px;font-size:10px}
    .cb:hover,.st-btn:hover{opacity:1;background:var(--hbg)}
    .grid{display:grid;grid-template-columns:1fr 1fr;border:1px solid var(--pbd);border-radius:8px;overflow:hidden;margin-bottom:8px}
    .cell{padding:6px 8px;border-right:1px solid var(--pbd);border-bottom:1px solid var(--pbd)}
    .cell:nth-child(even){border-right:none}.cell:nth-child(n+3){border-bottom:none}
    .cell .k{font-size:9.5px;opacity:.58}
    .cell .v{font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums}
    .shd{font-size:10.5px;font-weight:600;opacity:.78;margin-bottom:3px}
    .sl{display:flex;flex-direction:column;gap:2px;font-size:10px;font-variant-numeric:tabular-nums}
    .sl.exp{max-height:240px;overflow-y:auto}
    .sr,.st-h{display:grid;grid-template-columns:44px 32px 44px 40px 34px 1fr;gap:4px;padding:2px 4px;align-items:center}
    .st-h{font-size:9px;opacity:.48;border-bottom:1px solid var(--pbd)}
    .sr:nth-child(odd){background:var(--cbg);border-radius:4px}
    .rt{text-align:right;position:relative;overflow:hidden}
    .rt i{position:absolute;left:0;top:1px;bottom:1px;background:var(--hbg);z-index:-1;border-radius:3px}
    .st-btn{width:100%;margin-top:4px;padding:3px;border:1px solid var(--pbd);border-radius:6px;background:var(--cbg);font-size:10px;opacity:.78}
    .warn{margin-top:8px;padding:6px 8px;border-radius:7px;background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.25);color:#f59e0b;font-size:10px;display:flex;align-items:center;justify-content:space-between;gap:8px}
    .cmp{border:1px solid rgba(245,158,11,.45);background:rgba(245,158,11,.18);border-radius:5px;padding:2px 7px;font-size:10px;font-weight:600}
    .empty{font-size:11px;opacity:.65;padding:8px 4px 2px;text-align:center}
  `;

  function ensureHud(skip) {
    if (hud.on && hud.host?.isConnected && hud.anc?.isConnected && hud.host.parentElement === hud.row && hud.row.contains(hud.anc)) { if (!skip) renderHud(); return; }
    const btn = hud.on && ([...document.querySelectorAll('[data-testid="model-selector-trigger"]')].find(isVis) || [...document.querySelectorAll('button[aria-label],[role="button"][aria-label]')].find(b => (MODEL_RE.test((b.getAttribute('aria-label') || '').trim()) || MODEL_RE.test(origA.get(b)?.get('aria-label')?.o || '')) && isVis(b)));
    if (!btn?.parentElement) { stopRo(); hud.host?.remove?.(); hud.exp = false; hud.anc = hud.row = hud.bar = null; hud.obsW = 0; hud.mode = hud.fitSig = ''; return; }
    let row = btn.parentElement, after = btn;
    for (let i = 0, a = btn, p = btn.parentElement; i < 5 && p?.parentElement; i++, a = p, p = p.parentElement) {
      try { const s = getComputedStyle(p); if ((s.display === 'flex' || s.display === 'inline-flex') && !s.flexDirection.includes('column') && (p.getBoundingClientRect?.().height || 0) <= 84 && p.children.length >= 2) { row = p; after = a; break; } } catch {}
    }
    let bar = row;
    for (let i = 0, p = row.parentElement; i < 2 && p; i++, p = p.parentElement) {
      try { const s = getComputedStyle(p); if ((s.display === 'flex' || s.display === 'inline-flex') && !s.flexDirection.includes('column') && (p.getBoundingClientRect?.().height || 0) <= 84) bar = p; else break; } catch { break; }
    }
    if (!hud.host && typeof document.createElement === 'function') {
      try { hud.cap = Math.max(0, parseInt(localStorage.getItem('__agy_hud_ctx_cap') || '0', 10) || 0); hud.sty = localStorage.getItem('__agy_hud_style') === 'speed' ? 'speed' : 'full'; } catch {}
      const host = document.createElement('div'); host.id = '__agy_metrics_host';
      host.style.cssText = 'display:inline-flex;align-items:center;height:28px;min-width:0;max-width:100%;flex:0 999 auto;overflow:hidden;margin-left:2px;user-select:none;font-family:inherit';
      const sh = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
      sh.innerHTML = `<style>${CSS}</style><div class="w" id="w"><div class="pop" id="p"><div id="pb"></div></div><button type="button" class="chip" id="c" title="点击展开上下文与 Token 遥测详情"><svg id="rs" width="14" height="14" viewBox="0 0 16 16" style="transform:rotate(-90deg);flex-shrink:0"><circle cx="8" cy="8" r="5.5" fill="none" stroke="rgba(148,163,184,.26)" stroke-width="2"/><circle id="rg" cx="8" cy="8" r="5.5" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linecap="round"/></svg><span id="ct" class="num">0 / 1M</span><span id="md" class="md">·</span><span id="sd" class="dot"></span><span id="st" class="num">- tok/s</span></button></div>`;
      hud.host = host; hud.wrap = sh.getElementById('w');
      hud.e = Object.fromEntries(['c', 'rg', 'rs', 'ct', 'md', 'sd', 'st', 'p', 'pb'].map(k => [k, sh.getElementById(k)])); hud.e.pop = hud.e.p;
      hud.e.c?.addEventListener?.('click', e => { e.stopPropagation(); hud.exp = !hud.exp; renderHud(); if (hud.exp) posPop(); });
      hud.e.pop?.addEventListener?.('click', e => {
        e.stopPropagation(); const t = e.target?.closest ? e.target : null; if (!t) return;
        if (t.closest('.st-btn')) { hud.sExp = !hud.sExp; renderHud(); posPop(); }
        else if (t.closest('.zt')) { window.__agy_zh_enabled = !(window.__agy_zh_enabled !== false); renderHud(); }
        else if (t.closest('.cmp')) {
          const inp = [...document.querySelectorAll('[aria-label="Message input"],[aria-label="消息输入框"],[role="textbox"][contenteditable="true"],textarea')].find(x => x.isConnected && !x.closest?.(SKIP_HUD));
          if (!inp) return; hud.exp = false; renderHud(); inp.focus();
          if (inp.tagName === 'TEXTAREA' || inp.tagName === 'INPUT') { const s = Object.getOwnPropertyDescriptor((inp.tagName === 'INPUT' ? HTMLInputElement : HTMLTextAreaElement).prototype, 'value')?.set; s ? s.call(inp, '/compact') : (inp.value = '/compact'); inp.dispatchEvent(new Event('input', { bubbles: true })); }
          else if (!document.execCommand?.('insertText', false, '/compact')) { inp.textContent = '/compact'; inp.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '/compact' })); }
        } else if (t.closest('.sb')) { const s = t.closest('.sb').getAttribute('data-s') === 'speed' ? 'speed' : 'full'; if (hud.sty !== s) { hud.sty = s; try { localStorage.setItem('__agy_hud_style', s); } catch {} renderHud(true); posPop(); } }
        else if (t.closest('.cb')) { hud.cap = Math.max(0, parseInt(t.closest('.cb').getAttribute('data-c') || '0', 10) || 0); try { localStorage.setItem('__agy_hud_ctx_cap', String(hud.cap)); } catch {} renderHud(true); }
      });
    }
    if (!hud.host) return;
    hud.anc = btn; hud.row = row;
    if (hud.host.parentNode !== row || hud.host.previousElementSibling !== after) row.insertBefore(hud.host, after.nextSibling);
    if (hud.bar !== bar || !hud.ro) {
      hud.bar = bar; hud.obsW = 0; hud.mode = '';
      if (typeof ResizeObserver === 'function') {
        stopRo();
        hud.ro = new ResizeObserver(() => {
          if (uninst || document.hidden || !hud.on || !hud.host?.isConnected) return;
          const w = Math.round(hud.bar?.clientWidth || 0); if (w === hud.obsW) return;
          if (!hud.rRaf) hud.rRaf = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : f => setTimeout(f, 16))(() => { hud.rRaf = 0; if (hud.exp) posPop(); renderHud(true); });
        });
        hud.ro.observe(bar);
      }
    }
    try { const rs = getComputedStyle(row), bs = getComputedStyle(btn); hud.host.style.marginRight = rs.justifyContent === 'space-between' ? 'auto' : ''; if (bs.fontFamily) hud.host.style.fontFamily = hud.wrap.style.fontFamily = bs.fontFamily; if (bs.fontSize) hud.wrap.style.fontSize = bs.fontSize; if (bs.color) hud.wrap.style.setProperty('--agy-hud-fg', bs.color); } catch {}
    if (!skip) renderHud(true);
  }
  function renderHud(refit) {
    if (!hud.wrap || !hud.e) return;
    if (!hud.on || !hud.host?.isConnected) { if (hud.host) hud.host.style.display = 'none'; hud.wrap.style.display = 'none'; return; }
    const rEl = document.documentElement, dt = (rEl?.getAttribute?.('data-theme') || '').toLowerCase();
    let dark = dt === 'light' || rEl?.classList?.contains('light') ? false : (dt === 'dark' || rEl?.classList?.contains('dark') ? true : null);
    if (dark === null) { try { const cm = (typeof getComputedStyle === 'function' ? getComputedStyle(document.body).backgroundColor : '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/); dark = cm ? 0.299 * +cm[1] + 0.587 * +cm[2] + 0.114 * +cm[3] < 140 : true; } catch { dark = true; } }
    hud.wrap.classList.toggle('light', !dark); hud.wrap.classList.toggle('exp', hud.exp); syncRid();
    const m = pickConv(), ancN = (hud.anc?.isConnected ? (hud.anc.textContent || '').replace(/\s+/g, ' ').trim() : '') || '新对话';
    const domLim = hud.anc?.isConnected ? parseCtxW(hud.anc.getAttribute?.('data-context-window')) : 0; hud.cw = domLim;
    const lim = hud.cap > 0 ? hud.cap : (domLim || m?.contextLimit || (LIMITS.rules || []).find(([k]) => ancN.toLowerCase().includes(k))?.[1] || LIMITS.defaultLimit || 1000000);
    const ctx = m ? (+m.contextTokens || 0) : 0, pct = lim > 0 ? Math.min(100, 100 * ctx / lim) : 0;
    const wk = isWk(m); hud.wk = wk; try { window.__agy_hud_working = wk; } catch {}
    if (wk) startS(); else if (hud.live !== null) clrStream();
    const idle = m ? (m.lastTurnAvgTps ?? m.avgTps ?? m.lastTps ?? null) : null, zhOn = window.__agy_zh_enabled !== false, e = hud.e;
    const modes = hud.sty === 'speed' ? ['tps_full', 'tps'] : ['full', 'compact', 'tps_full', 'tps'];
    const applyMode = md => {
      const showCtx = md === 'full' || md === 'compact', short = md === 'compact' || md === 'tps';
      const live = (wk && hud.live) ? hud.live : (wk && m?.currentTurnTps != null ? (short ? Math.round(m.currentTurnTps) : m.currentTurnTps) : null);
      e.rs.style.display = showCtx ? '' : 'none';
      if (showCtx) { const c = 2 * Math.PI * 5.5; e.rg.setAttribute('stroke', !m ? '#94a3b8' : (pct >= 85 ? '#ef4444' : (pct >= 65 ? '#f59e0b' : (dark ? '#60a5fa' : '#2563eb')))); e.rg.setAttribute('stroke-dasharray', c.toFixed(2)); e.rg.setAttribute('stroke-dashoffset', (c * (1 - pct / 100)).toFixed(2)); }
      e.ct.style.display = showCtx ? '' : 'none';
      if (showCtx) e.ct.textContent = !m ? (md === 'full' ? `0 / ${fTok(lim)}` : '0') : (md === 'full' ? `${fTok(ctx)} / ${fTok(lim)} (${pct.toFixed(1)}%)` : `${fTok(ctx)} (${Math.round(pct)}%)`);
      e.md.style.display = showCtx ? '' : 'none'; e.sd.style.display = e.st.style.display = '';
      e.sd.className = wk ? 'dot live' : 'dot';
      e.st.textContent = wk ? (live != null ? (short ? `${live} t/s` : `工作中 ${live} tok/s`) : '工作中') : (idle != null ? (short ? `${Math.round(idle)} t/s` : `上次平均 ${idle} tok/s`) : (short ? (showCtx && !m ? '新对话' : '- t/s') : (!m ? (showCtx ? '新对话' : '- tok/s') : '暂无测速')));
    };
    const fits = (bRow, bBar) => {
      const cr = e.c.getBoundingClientRect(), hr = hud.host.getBoundingClientRect(), rr = hud.row.getBoundingClientRect();
      const need = cr.width || e.c.offsetWidth || e.c.scrollWidth || 0;
      if (!need || hr.width + 1 < need || (e.c.clientWidth > 0 && e.c.scrollWidth > e.c.clientWidth + 1)) return false;
      if (rr.width > 0 && (hr.right > rr.right + 1 || hr.left < rr.left - 1)) return false;
      if (bRow != null && hud.row.scrollWidth > Math.max(hud.row.clientWidth, bRow) + 1) return false;
      if (hud.bar && hud.bar !== hud.row && hud.bar.clientWidth > 0) {
        const br = hud.bar.getBoundingClientRect?.();
        if (br && br.width > 0 && hr.right > br.right + 1) return false;
        if (bBar != null && hud.bar.scrollWidth > Math.max(hud.bar.clientWidth, bBar) + 1) return false;
      }
      return true;
    };
    const canMeas = !!(hud.row?.clientWidth > 0 && hud.host.getBoundingClientRect && e.c?.getBoundingClientRect);
    const obsW = Math.round(hud.bar?.clientWidth || hud.row?.clientWidth || 0), fitSig = `${hud.sty}|${+wk}|${m ? 1 : 0}|${idle != null ? 1 : 0}|${lim}`;
    let needFit = !!refit || obsW !== hud.obsW || fitSig !== hud.fitSig || !hud.mode || (hud.mode !== 'hidden' && !modes.includes(hud.mode));
    if (!canMeas) {
      hud.host.style.display = 'inline-flex'; hud.wrap.style.display = 'inline-flex';
      hud.mode = modes[0]; hud.obsW = obsW; hud.fitSig = fitSig; applyMode(hud.mode);
    } else if (!needFit && hud.mode === 'hidden') {
      hud.host.style.display = 'none'; hud.wrap.style.display = 'none';
    } else {
      if (!needFit) {
        hud.host.style.display = 'inline-flex'; hud.wrap.style.display = 'inline-flex';
        applyMode(hud.mode); if (!fits(null, null)) needFit = true;
      }
      if (needFit) {
        hud.obsW = obsW; hud.fitSig = fitSig; hud.host.style.display = 'none';
        const bRow = hud.row.scrollWidth || 0, bBar = (hud.bar && hud.bar !== hud.row) ? (hud.bar.scrollWidth || 0) : 0;
        hud.host.style.display = 'inline-flex'; hud.wrap.style.display = 'inline-flex';
        let picked = '';
        for (const md of modes) { applyMode(md); if (fits(bRow, bBar)) { picked = md; break; } }
        if (picked) hud.mode = picked;
        else { hud.mode = 'hidden'; hud.host.style.display = 'none'; hud.wrap.style.display = 'none'; if (hud.exp) { hud.exp = false; hud.sExp = false; hud.pk = ''; hud.wrap.classList.toggle('exp', false); } }
      }
    }

    if (!hud.exp) { hud.sExp = false; hud.pk = ''; return; }
    posPop();
    const nat = !!document.querySelector('[data-testid="context-usage-indicator"]'), pk = `${+dark}|${+zhOn}|${hud.cap}|${lim}|${hud.sty}|${+nat}|${+wk}|${+hud.sExp}|${m?.convId || ''}|${m?.updatedAt || 0}|${ctx}`;
    if (pk === hud.pk) return; hud.pk = pk;

    const presets = (LIMITS.presets || [0, 1000000, 512000, 272000, 256000, 200000]).map(v => `<button type="button" class="cb${hud.cap === v ? ' on' : ''}" data-c="${+v}">${v ? esc(fTok(v)) : '自动'}</button>`).join('');
    const seg = `<span class="seg"><button type="button" class="sb${hud.sty === 'full' ? ' on' : ''}" data-s="full">完整</button><button type="button" class="sb${hud.sty === 'speed' ? ' on' : ''}" data-s="speed" title="${nat ? '检测到原生上下文指示器，切换为 TPS 避免重复' : '仅展示速度'}">TPS</button></span>`;
    const cT = m ? (+m.cacheTokens || 0) : 0, iT = m ? (+m.inputTokens || 0) : 0, oT = m ? (+m.lastOutputTokens || 0) : 0, hitR = ctx > 0 ? +(100 * cT / ctx).toFixed(1) : 0;
    const cP = lim > 0 ? Math.min(100, 100 * cT / lim) : 0, iP = lim > 0 ? Math.min(Math.max(0, 100 - cP), 100 * iT / lim) : 0, oP = lim > 0 ? Math.min(Math.max(0, 100 - cP - iP), 100 * oT / lim) : 0;
    const bars = [[cP, 's1'], [iP, 's2'], [oP, 's3']].map(([p, c]) => p > 0 ? `<i class="${c}" style="width:${p.toFixed(2)}%"></i>` : '').join('');
    const head = `<div class="hd"><span class="hl" title="${m?.convId ? '会话 #' + esc(String(m.convId).slice(0, 8)) : ''}">${esc(m ? (m.modelName || '未知模型') : ancN)}</span><div class="hr">${seg}<button type="button" class="zt${zhOn ? '' : ' en'}" title="原地切换中/英文">${zhOn ? '中' : 'EN'}</button>${wk ? '<span class="tag live"><i class="dot live"></i>实时运行</span>' : `<span class="tag">${m ? '空闲' : '新对话'}</span>`}</div></div><div class="box"><div class="row"><span>上下文</span><span class="num">${esc(fNum(ctx))} / ${esc(fNum(lim))} (${pct.toFixed(1)}%)</span></div><div class="trk${pct >= 85 ? ' danger' : (pct >= 65 ? ' warn' : '')}">${bars}</div>${m ? `<div class="leg"><span><i class="s1"></i>缓存 ${esc(fTok(cT))} (${hitR}%)</span><span><i class="s2"></i>新增 ${esc(fTok(iT))}</span><span><i class="s3"></i>输出 ${esc(fTok(oT))}</span></div>` : ''}<div class="cap"><span>窗口基准</span><div class="cg">${presets}</div></div></div>`;
    if (!m) { hud.e.pb.innerHTML = head + '<div class="empty">发送消息并完成首次模型调用后显示遥测数据。</div>'; return; }

    const ltD = +m.lastTurnDurationSec, ltO = +m.lastTurnOutputTokens, e2eV = (ltD > 0.5 && ltO > 0) ? +(ltO / ltD).toFixed(1) : null;
    const e2e = (e2eV != null && e2eV <= 600 && m.lastTurnAvgTps && Math.abs(m.lastTurnAvgTps - e2eV) >= 3) ? `｜含工具全程 ${e2eV} tok/s` : '';
    const dur = Number.isFinite(ltD) && m.lastTurnDurationSec != null ? ` · ${ltD >= 60 ? Math.floor(ltD / 60) + 'm' + Math.round(ltD % 60) + 's' : ltD + 's'}` : '';
    const steps = (m.recentSteps || []).slice().reverse(), extra = Math.max(0, steps.length - 3), vis = (hud.sExp || !extra) ? steps : steps.slice(0, 3);
    const maxT = vis.reduce((a, s) => Math.max(a, Number.isFinite(+s.tps) && +s.tps > 0 ? +s.tps : 0), 1);
    const stH = steps.length ? `<div class="shd"><span>调用轨迹明细</span><span>${m.modelSteps > steps.length ? `近 ${steps.length} / 共 ${Number(m.modelSteps)}` : `共 ${steps.length}`} 步</span></div><div class="st-h"><span>步次</span><span>类型</span><span>上下文</span><span>输出</span><span style="text-align:right">耗时</span><span style="text-align:right">速度</span></div><div class="sl${hud.sExp ? ' exp' : ''}">${vis.map(s => {
      const tps = Number.isFinite(+s.tps) && +s.tps > 0 ? +s.tps : 0, w = tps ? Math.max(8, Math.round(100 * tps / maxT)) : 0, dtL = Number.isFinite(+s.dt) ? esc(+s.dt + 's') : '-';
      return `<div class="sr" title="上下文 ${esc(fNum(s.ctx))}｜输出 ${esc(fNum(s.out))}｜耗时 ${dtL}"><span>${esc(String(s.label || ('#' + (s.step ?? ''))).replace(/^第/, 'R').replace(/轮·/, '·'))}</span><span>${esc(s.kind || '调用')}</span><span>${esc(fTok(s.ctx))}</span><span>${esc(fTok(s.out))}</span><span class="rt">${dtL}</span><span class="rt">${tps ? esc(tps + ' t/s') : '-'}<i style="width:${w}%"></i></span></div>`;
    }).join('')}</div>${extra ? `<button type="button" class="st-btn">${hud.sExp ? '收起至最近 3 次 ▴' : `展开其余 ${extra} 次 ▾`}</button>` : ''}` : '';
    const cells = [[`${wk ? '本轮均速' : '上次均速'} (${Number(m.lastTurnSteps) || 1}步${esc(dur)})`, m.lastTurnAvgTps != null ? `${Number(m.lastTurnAvgTps)} tok/s` : '-', `纯模型生成均速${e2e}`], ['最近单步', m.lastTps != null ? `${Number(m.lastTps)} tok/s` : '-'], ['会话均速', m.avgTps != null ? `${Number(m.avgTps)} tok/s` : '-'], ['本轮 / 累计产出', `${fTok(m.lastTurnOutputTokens)} / ${fTok(m.totalOutputTokens)}`]].map(([k, v, t]) => `<div class="cell"${t ? ` title="${esc(t)}"` : ''}><div class="k">${k}</div><div class="v">${esc(v)}</div></div>`).join('');
    hud.e.pb.innerHTML = head + `<div class="grid">${cells}</div>` + stH + (pct >= 50 ? '<div class="warn"><span>上下文已过半，可压缩历史释放窗口</span><button type="button" class="cmp">填入 /compact</button></div>' : '');
  }

  const onNav = () => { if (!document.hidden) { if (syncRid()) { for (const n of origT.keys()) if (!n.isConnected) origT.delete(n); if (window.__agy_zh_enabled !== false && document.body) enqueue(document.body); } ensureHud(); } };
  const addL = (t, ev, fn) => { if (t?.addEventListener) { t.addEventListener(ev, fn); hud.ls.push([t, ev, fn]); } };
  const closePop = () => { if (hud.exp) { hud.exp = false; renderHud(); } };
  const observer = new MutationObserver(muts => {
    if (restoring) return;
    if (hud.on) {
      let hint = false; const allow = !!(hud.host && detWork() !== 'idle'), now = allow ? Date.now() : 0;
      for (const m of muts) { if (allow && (m.type === 'characterData' || m.type === 'childList')) recStream(m, now); if (m.type !== 'characterData') hint = true; }
      if (hint && !hud.dT) hud.dT = setTimeout(() => { hud.dT = null; if (document.hidden || !hud.on) return; if (!hud.host?.isConnected) ensureHud(); else if (!hud.sT) { const rc = syncRid(), wk = isWk(pickConv()), cw = hud.anc?.isConnected ? parseCtxW(hud.anc.getAttribute?.('data-context-window')) : 0; if (rc || wk !== hud.wk || cw !== hud.cw) { renderHud(); if (wk) startS(); } } }, 100);
    }
    if (window.__agy_zh_enabled === false) return;
    const pT = tText, pA = tAttr, pQ = queue.size;
    for (const m of muts) { if (m.type === 'characterData') processText(m.target, false); else if (m.type === 'attributes') processAttrs(m.target, false); else if (m.type === 'childList') for (const n of m.addedNodes) enqueue(n); }
    if (tText !== pT || tAttr !== pA || queue.size !== pQ) syncStats();
  });
  const observe = () => document.body && observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: TR_ATTRS });

  window.__agy_update_metrics = pl => { hud.pl = pl || null; syncRid(); if (pickConv()?.isWorking) startS(); ensureHud(true); renderHud(); };
  Object.defineProperty(window, '__agy_hud_enabled', { configurable: true, get: () => hud.on, set: v => { hud.on = !!v; ensureHud(true); renderHud(); } });
  Object.defineProperty(window, '__agy_zh_enabled', {
    configurable: true, get: () => window.__agy_zh_flag !== false,
    set: v => {
      const nx = !!v; if (window.__agy_zh_flag === nx) return; window.__agy_zh_flag = nx;
      doneT = new WeakMap(); doneA = new WeakMap(); activeTask = null; queue.clear();
      if (nx) { observe(); if (document.body) walkRoot(document.body, 0); }
      else { restoring = true; try { restored = restoreEn(); } finally { try { observer.takeRecords(); } catch {} restoring = false; } }
      syncStats(); renderHud();
    },
  });
  window.__agy_zh_flag = INIT_ZH ? (prevZh ?? true) : false;
  window.__agy_zh_uninstall = () => {
    uninst = true; clearTimeout(bootT); clearTimeout(hud.dT); stopS(); stopRo(); document.removeEventListener('DOMContentLoaded', boot);
    try { observer.disconnect(); } catch {} queue.clear(); activeTask = null; tCache.clear();
    for (const [t, ev, fn] of hud.ls) try { t.removeEventListener(ev, fn); } catch {} hud.ls = [];
    if (hud.op && typeof history !== 'undefined' && history) { history.pushState = hud.op; history.replaceState = hud.or; hud.op = hud.or = null; }
    document.getElementById('__agy_metrics_host')?.remove?.(); hud.host = hud.wrap = hud.e = hud.anc = hud.row = hud.bar = null; hud.obsW = 0; hud.mode = hud.fitSig = ''; hud.exp = false; hud.pk = ''; clrStream();
    const n = restoreEn(); for (const k of ['__agy_update_metrics', '__agy_zh_stats', '__agy_hud_working']) { try { delete window[k]; } catch { window[k] = undefined; } }
    return n;
  };
  function boot() {
    if (uninst) return;
    if (!document.body) { bootT = setTimeout(boot, 50); return; }
    syncRid(); observe(); addL(document, 'visibilitychange', onNav); addL(window, 'popstate', onNav);
    if (typeof history !== 'undefined' && history && !hud.op) { hud.op = history.pushState; hud.or = history.replaceState; history.pushState = function() { const r = hud.op.apply(this, arguments); onNav(); return r; }; history.replaceState = function() { const r = hud.or.apply(this, arguments); onNav(); return r; }; }
    if (window.__agy_zh_flag !== false) walkRoot(document.body, 0);
    if (INIT_HUD) { ensureHud(); addL(document, 'click', e => (!hud.host || (e.target !== hud.host && !hud.host.contains(e.target))) && closePop()); addL(document, 'keydown', e => e.key === 'Escape' && closePop()); addL(window, 'resize', () => { if (hud.exp) posPop(); renderHud(true); }); }
    syncStats(); console.log(`[汉化] observer_plus v${ENGINE_VERSION} 已激活｜词条 ${dictCount}｜汉化 ${window.__agy_zh_flag !== false}｜监测 ${INIT_HUD}`);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})(%%DICT%%);
