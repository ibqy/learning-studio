// AI 学习内容生成 —— 走 wx.cloud.extend.AI（小程序端发起）
// 采用「规划 → 文章 → 逐文件代码」三段式：避免把整篇 Markdown 与代码塞进单个 JSON 字符串导致转义失败或截断
// 云环境与模型配置见 utils/config.js；发布由云函数完成
const { PROVIDER, MODEL } = require('./config');
const CALL_TIMEOUT_MS = 60000;

function getModel() {
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.extend || !wx.cloud.extend.AI) return null;
  return wx.cloud.extend.AI.createModel(PROVIDER);
}

function isCloudReady() {
  return !!getModel();
}

function cleanJson(text) {
  if (!text) return '';
  return String(text).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
}

function tryParse(text) {
  const s = cleanJson(text);
  try { return JSON.parse(s); } catch (e) {}
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(s.slice(start, end + 1)); } catch (e2) {}
  }
  return null;
}

function stripFence(text) {
  const s = String(text || '').trim();
  const m = s.match(/^```[A-Za-z0-9_+-]*\s*\n([\s\S]*?)\n```$/);
  return m ? m[1].trim() : s;
}

function withTimeout(promise, ms) {
  return new Promise(function (resolve, reject) {
    let done = false;
    const timer = setTimeout(function () {
      if (!done) { done = true; reject(new Error('AI 响应超时（' + Math.round(ms / 1000) + ' 秒）')); }
    }, ms);
    Promise.resolve(promise).then(function (v) {
      if (!done) { done = true; clearTimeout(timer); resolve(v); }
    }).catch(function (err) {
      if (!done) { done = true; clearTimeout(timer); reject(err); }
    });
  });
}

async function call(prompt) {
  const model = getModel();
  if (!model) return null;
  try {
    const res = await withTimeout(model.generateText({
      model: MODEL,
      messages: [{ role: 'user', content: prompt }]
    }), CALL_TIMEOUT_MS);
    return res && res.choices && res.choices[0] && res.choices[0].message
      ? res.choices[0].message.content : null;
  } catch (e) {
    console.error('[ai] call failed:', e && e.message ? e.message : e);
    return null;
  }
}

function str(v) {
  return v === null || v === undefined ? '' : String(v);
}

function arr(v) {
  return Array.isArray(v) ? v : [];
}

function commonRules(params) {
  const p = params || {};
  return [
    '学习主题：' + str(p.topic).trim(),
    '难度定位：' + str(p.difficulty || '入门'),
    '技术栈：' + str(p.stack || '通用'),
    str(p.extraNote || '').trim() ? ('用户额外要求（必须遵守）：' + str(p.extraNote).trim()) : '',
    '技术陈述必须准确；只写确定的通用事实，不编造版本号、不存在的接口或虚构报错信息。',
    '不泄露密钥、令牌或真实账号密码；示例中的凭据统一使用占位符。'
  ].filter(Boolean).join('\n');
}

// 第 1 步：只生成体积很小的规划 JSON，保证结构化解析稳定
function buildPlanPrompt(params) {
  const p = params || {};
  const type = str(p.type || 'both');
  const codeCount = type === 'article' ? 0 : (type === 'code' ? 2 : 2);
  return [
    '你是一位严谨的工程技术讲师。请为下面的学习主题制定产出规划，只返回规划，不写正文。',
    commonRules(p),
    '',
    '产出形式：' + (type === 'article' ? '仅学习文章' : (type === 'code' ? '示例代码为主 + 说明文档' : '学习文章 + 示例代码')),
    '代码文件数量：' + codeCount + '（为 0 时 files 返回 []）',
    '每个文件名只含英文字母、数字、点、下划线或短横线，且以字母或数字开头（如 Demo.java、index.js）。',
    '',
    '只返回严格 JSON，不要任何多余文字：',
    '{"title":"学习标题","summary":"一句话简介，不超过 80 字","tags":["标签1","标签2"],'
    + '"outline":["章节1","章节2","章节3"],"files":[{"name":"Demo.java","purpose":"这个文件演示什么"}]}'
  ].join('\n');
}

// 第 2 步：按规划写纯 Markdown 文章，不再嵌套 JSON 转义
function buildArticlePrompt(params, plan) {
  const p = params || {};
  const isCodeOnly = str(p.type || 'both') === 'code';
  return [
    isCodeOnly ? '请为一份示例代码写中文说明文档（Markdown）。' : '请写一篇可直接发布到 GitHub 的中文学习文章（Markdown）。',
    commonRules(p),
    '标题：' + str(plan.title || p.topic),
    '简介：' + str(plan.summary || ''),
    '章节规划：' + (arr(plan.outline).join(' → ') || '学习目标、核心概念、分步实现、常见错误与边界、验证清单、延伸阅读'),
    arr(plan.files).length ? ('配套代码文件：' + arr(plan.files).map(function (f) { return str(f.name) + '（' + str(f.purpose) + '）'; }).join('、')) : '',
    '',
    isCodeOnly
      ? '结构包含：用途与前置依赖、运行方式、关键实现说明、常见错误与边界、验证清单。'
      : '结构包含：学习目标、核心概念、分步实现、常见错误与边界、验证清单、延伸阅读。',
    '直接输出 Markdown 正文，从一级标题开始，不要包裹 ```markdown 代码块，不要在前后加解释。'
  ].filter(Boolean).join('\n');
}

// 第 3 步：逐个生成代码文件，避免长代码在 JSON 中被转义破坏
function buildCodePrompt(params, plan, file) {
  const p = params || {};
  return [
    '请写出一个完整、可直接运行的示例文件。',
    commonRules(p),
    '所属主题：' + str(plan.title || p.topic),
    '文件名：' + str(file.name),
    '文件职责：' + str(file.purpose || ''),
    '技术要求：代码完整，不写「略」「此处省略」；在文件头注释中写明前置依赖与运行方式。',
    '直接输出纯代码，不要包裹 ``` 代码块，不要在前后加解释文字。'
  ].join('\n');
}

function safeFileName(name, index) {
  let cleaned = str(name).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60);
  cleaned = cleaned.replace(/\.+$/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    cleaned = 'snippet-' + (index + 1) + '.txt';
  }
  return cleaned;
}

function makeSlug() {
  const d = new Date();
  const pad = function (n) { return n < 10 ? '0' + n : String(n); };
  const date = String(d.getFullYear()) + pad(d.getMonth() + 1) + pad(d.getDate());
  const rand = Math.random().toString(36).slice(2, 6);
  return 'ls-' + date + '-' + rand;
}

function yamlStr(v) {
  return '"' + str(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim() + '"';
}

// 规整为稳定结构，并生成可直接提交到 GitHub 的文件列表
function normalizeContent(plan, article, codeFiles, meta) {
  const m = meta || {};
  const slug = makeSlug();
  const p = plan || {};
  const title = str(p.title || m.topic || '学习记录').trim();
  const summary = str(p.summary || '').trim();
  const tags = arr(p.tags).map(str).filter(Boolean).slice(0, 6);
  const body = stripFence(article || '').trim();
  const files = arr(codeFiles).filter(function (x) { return x && x.content; });

  const now = new Date().toISOString();
  const fm = [
    '---',
    'title: ' + yamlStr(title),
    'summary: ' + yamlStr(summary),
    'difficulty: ' + yamlStr(m.difficulty || '入门'),
    'stack: ' + yamlStr(m.stack || '通用'),
    'tags: [' + tags.map(yamlStr).join(', ') + ']',
    'created: ' + yamlStr(now),
    'source: "学习工坊小程序"',
    '---',
    ''
  ].join('\n');

  const publishFiles = [{
    path: 'articles/' + slug + '.md',
    content: fm + (body || '# ' + title + '\n') + '\n'
  }];
  files.forEach(function (f) {
    publishFiles.push({
      path: 'code/' + slug + '/' + safeFileName(f.name, files.indexOf(f)),
      content: f.content + (f.content.endsWith('\n') ? '' : '\n')
    });
  });

  return {
    id: slug,
    title: title,
    summary: summary,
    tags: tags,
    difficulty: str(m.difficulty || '入门'),
    stack: str(m.stack || '通用'),
    topic: str(m.topic || ''),
    type: str(m.type || 'both'),
    article: body,
    codeFiles: files,
    publishFiles: publishFiles,
    createdAt: now
  };
}

async function generateLearning(params, onProgress) {
  const p = params || {};
  const report = typeof onProgress === 'function' ? onProgress : function () {};
  if (!isCloudReady()) return null;

  report('plan');
  const plan = tryParse(await call(buildPlanPrompt(p)));
  if (!plan || typeof plan !== 'object' || !str(plan.title).trim()) {
    console.error('[ai] plan step failed');
    return null;
  }

  report('article');
  const article = await call(buildArticlePrompt(p, plan));
  if (!article || !str(article).trim()) {
    console.error('[ai] article step failed');
    return null;
  }

  const codeFiles = [];
  const wanted = str(p.type || 'both') === 'article' ? [] : arr(plan.files).slice(0, 2);
  for (let i = 0; i < wanted.length; i++) {
    report('code', i + 1, wanted.length);
    const code = await call(buildCodePrompt(p, plan, wanted[i]));
    if (code && str(code).trim()) {
      codeFiles.push({ name: safeFileName(wanted[i].name, i), content: stripFence(code).trim() });
    }
  }

  return normalizeContent(plan, article, codeFiles, p);
}

module.exports = {
  getModel, isCloudReady, call, tryParse, stripFence,
  buildPlanPrompt, buildArticlePrompt, buildCodePrompt,
  normalizeContent, generateLearning
};
