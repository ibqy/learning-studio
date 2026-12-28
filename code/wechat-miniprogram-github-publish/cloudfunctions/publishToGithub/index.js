// 云函数：把学习内容以「单次原子提交」发布到固定 GitHub 账号 ibqy
// 依赖：Node.js 内置 https；若启用 ALLOWED_OPENIDS 白名单，需额外安装 wx-server-sdk
// 环境变量：
//   GITHUB_TOKEN      必需，具备目标仓库 Contents 读写权限的 fine-grained PAT
//   GITHUB_OWNER      可选，默认 ibqy
//   GITHUB_DEFAULT_REPO 可选，默认 learning-studio
//   ALLOWED_REPOS     可选，逗号分隔的仓库白名单，默认只允许 GITHUB_DEFAULT_REPO
//   ALLOWED_OPENIDS   可选，逗号分隔的微信 OPENID 白名单；配置后仅白名单用户可发布
// 官方 API 参考：https://docs.github.com/en/rest/git/trees / commits / refs
const https = require('https');

const DEFAULT_OWNER = process.env.GITHUB_OWNER || 'ibqy';
const DEFAULT_REPO = process.env.GITHUB_DEFAULT_REPO || 'learning-studio';
const ALLOWED_REPOS = (process.env.ALLOWED_REPOS || DEFAULT_REPO)
  .split(',').map(function (s) { return s.trim(); }).filter(Boolean);
const ALLOWED_OPENIDS = (process.env.ALLOWED_OPENIDS || '')
  .split(',').map(function (s) { return s.trim(); }).filter(Boolean);
const MAX_FILES = 6;
const MAX_TOTAL_BYTES = 512 * 1024;
const MAX_SINGLE_BYTES = 256 * 1024;
const INDEX_START = '<!-- LEARNING_STUDIO_INDEX_START -->';
const INDEX_END = '<!-- LEARNING_STUDIO_INDEX_END -->';

let readOpenId = function () { return ''; };
try {
  const cloud = require('wx-server-sdk');
  cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
  readOpenId = function () {
    const ctx = cloud.getWXContext();
    return ctx && ctx.OPENID ? ctx.OPENID : '';
  };
} catch (e) {
  // 未安装 wx-server-sdk 时无法读取 OPENID；若配置了 ALLOWED_OPENIDS 将直接拒绝发布
}

function githubRequest(method, apiPath, body, token) {
  return new Promise(function (resolve, reject) {
    const payload = body ? JSON.stringify(body) : '';
    const req = https.request({
      hostname: 'api.github.com',
      path: apiPath,
      method: method,
      headers: {
        'User-Agent': 'learning-studio-miniprogram',
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
        'Authorization': 'Bearer ' + token,
        'Content-Length': Buffer.byteLength(payload, 'utf8')
      }
    }, function (res) {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', function (chunk) { data += chunk; });
      res.on('end', function () {
        let json = null;
        try { json = data ? JSON.parse(data) : null; } catch (e) {}
        resolve({ status: res.statusCode, data: json, raw: data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function safeSegment(s, label) {
  const v = typeof s === 'string' ? s.trim() : '';
  if (!v || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v) || v === '.' || v === '..') {
    throw new Error(label + ' 只支持字母数字开头，且仅含字母、数字、点、下划线和短横线');
  }
  return v;
}

function safeBranch(s) {
  const v = typeof s === 'string' ? s.trim() : '';
  if (!v || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v) || v.indexOf('..') >= 0 || v.indexOf('//') >= 0) {
    throw new Error('分支名不合法');
  }
  return v;
}

// 只允许 articles/、code/、notes/ 三类路径，禁止路径穿越与根目录写入
function safePath(s) {
  const v = typeof s === 'string' ? s.trim().replace(/^\/+/, '') : '';
  if (v.length > 180 || v.indexOf('..') >= 0 || v.indexOf('//') >= 0) {
    throw new Error('文件路径不合法：' + s);
  }
  if (!/^(articles|code|notes)\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v)) {
    throw new Error('文件路径必须以 articles/、code/ 或 notes/ 开头，且只含安全字符：' + s);
  }
  return v;
}

function apiError(status, data) {
  const msg = data && data.message ? data.message : '';
  if (!status) return 'GitHub API 无响应：' + (msg || '网络错误');
  if (status === 401) return 'GitHub 令牌无效或已过期，请更新云函数环境变量 GITHUB_TOKEN';
  if (status === 403) return 'GitHub 权限不足或触发限流：' + (msg || '403');
  if (status === 404) return '仓库或分支不存在，请先在账号下创建仓库：' + (msg || '404');
  if (status === 409) return '分支已被并发修改，请重试：' + (msg || '409');
  if (status === 422) return 'GitHub 校验失败，请检查文件内容与大小：' + (msg || '422');
  return 'GitHub API 返回 ' + status + '：' + (msg || '未知错误');
}

function assertOk(res, action) {
  if (res.status < 200 || res.status >= 300) {
    throw new Error(action + '失败：' + apiError(res.status, res.data));
  }
  return res.data;
}

function escapeCell(s) {
  return String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

// 在 README.md 的标记区间内维护「已发布内容」表格，保持幂等
function updateIndex(content, row) {
  const original = typeof content === 'string' ? content : '';
  const block = [
    INDEX_START,
    '| 主题 | 文章 |',
    '| --- | --- |',
    row
  ].join('\n') + '\n' + INDEX_END;
  const start = original.indexOf(INDEX_START);
  const end = original.indexOf(INDEX_END);
  if (start >= 0 && end > start) {
    return original.slice(0, start) + block + original.slice(end + INDEX_END.length);
  }
  const header = '# 学习工坊输出仓库\n\n由「学习工坊」小程序生成并发布的学习文章与代码。\n\n';
  return header + block + '\n' + (original ? original : '');
}

async function readReadme(owner, repo, branch, token) {
  const res = await githubRequest(
    'GET',
    '/repos/' + owner + '/' + repo + '/contents/README.md?ref=' + encodeURIComponent(branch),
    null,
    token
  );
  if (res.status === 404) return '';
  if (res.status !== 200) throw new Error(apiError(res.status, res.data));
  if (!res.data || !res.data.content) return '';
  return Buffer.from(res.data.content.replace(/\n/g, ''), 'base64').toString('utf8');
}

function fileUrl(owner, repo, branch, path) {
  return 'https://github.com/' + owner + '/' + repo + '/blob/' + branch + '/' + path.split('/').map(encodeURIComponent).join('/');
}

exports.main = async function (event) {
  const e = event || {};
  const token = process.env.GITHUB_TOKEN || '';
  const restricted = ALLOWED_OPENIDS.length > 0;

  if (e.action === 'checkConfig') {
    return {
      ok: true,
      action: 'checkConfig',
      owner: DEFAULT_OWNER,
      defaultRepo: DEFAULT_REPO,
      allowedRepos: ALLOWED_REPOS,
      configured: !!token,
      restricted: restricted
    };
  }

  if (e.action !== 'publish') {
    return { ok: false, error: '未知操作：' + String(e.action || '') };
  }
  if (!token) {
    return { ok: false, error: '云函数未配置 GITHUB_TOKEN，请先在云开发控制台设置该环境变量' };
  }
  if (restricted) {
    const openid = readOpenId();
    if (!openid) {
      return { ok: false, error: '已启用 OPENID 白名单，但缺少 wx-server-sdk，无法验证调用者身份' };
    }
    if (ALLOWED_OPENIDS.indexOf(openid) < 0) {
      return { ok: false, error: '当前微信用户不在发布白名单内' };
    }
  }

  let owner, repo, branch, files, title, articlePath, entries;
  try {
    owner = safeSegment(e.owner || DEFAULT_OWNER, '账号');
    if (owner !== DEFAULT_OWNER) {
      throw new Error('发布账号固定为 ' + DEFAULT_OWNER + '，不接受其他账号');
    }
    repo = safeSegment(e.repo || DEFAULT_REPO, '仓库名');
    if (ALLOWED_REPOS.indexOf(repo) < 0) {
      throw new Error('仓库 ' + repo + ' 不在允许列表内：' + ALLOWED_REPOS.join(', '));
    }
    branch = safeBranch(e.branch || 'main');
    files = Array.isArray(e.files) ? e.files : [];
    if (!files.length || files.length > MAX_FILES) {
      throw new Error('一次发布需要 1 到 ' + MAX_FILES + ' 个文件');
    }

    entries = [];
    let totalBytes = 0;
    files.forEach(function (f) {
      const path = safePath(f && f.path);
      const content = f && typeof f.content === 'string' ? f.content : '';
      if (!content) throw new Error('文件内容不能为空：' + path);
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > MAX_SINGLE_BYTES) throw new Error('单文件超过 ' + MAX_SINGLE_BYTES + ' 字节上限：' + path);
      totalBytes += bytes;
      entries.push({ path: path, mode: '100644', type: 'blob', content: content });
    });
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error('本次发布内容超过 ' + MAX_TOTAL_BYTES + ' 字节上限');
    }
    title = typeof e.title === 'string' ? e.title.trim() : '';
    articlePath = entries[0].path;
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : '参数校验失败' };
  }

  try {
    // 1. 获取当前分支指向的提交与 tree，后续用它做 base_tree，保证不覆盖仓库其他文件
    const refRes = await githubRequest(
      'GET',
      '/repos/' + owner + '/' + repo + '/git/ref/heads/' + encodeURIComponent(branch),
      null,
      token
    );
    const ref = assertOk(refRes, '读取分支');
    const baseCommitSha = ref.object && ref.object.sha;
    if (!baseCommitSha) throw new Error('分支缺少提交 SHA');

    const commitRes = await githubRequest(
      'GET',
      '/repos/' + owner + '/' + repo + '/git/commits/' + encodeURIComponent(baseCommitSha),
      null,
      token
    );
    const baseCommit = assertOk(commitRes, '读取提交');
    const baseTreeSha = baseCommit.tree && baseCommit.tree.sha;
    if (!baseTreeSha) throw new Error('提交缺少 tree SHA');

    // 2. 在同一棵树中更新 README 索引与所有内容文件
    const allEntries = entries.slice();
    if (articlePath.indexOf('articles/') === 0) {
      const existingReadme = await readReadme(owner, repo, branch, token);
      const label = title || articlePath;
      const row = '| ' + escapeCell(label) + ' | [' + escapeCell(articlePath) + '](' + articlePath + ') |';
      allEntries.push({ path: 'README.md', mode: '100644', type: 'blob', content: updateIndex(existingReadme, row) });
    }

    const treeRes = await githubRequest(
      'POST',
      '/repos/' + owner + '/' + repo + '/git/trees',
      { base_tree: baseTreeSha, tree: allEntries },
      token
    );
    const tree = assertOk(treeRes, '创建 Git tree');

    // 3. 用单次提交承载全部文件
    const newCommitRes = await githubRequest(
      'POST',
      '/repos/' + owner + '/' + repo + '/git/commits',
      {
        message: 'feat(learning): ' + (title || 'publish learning content'),
        tree: tree.sha,
        parents: [baseCommitSha]
      },
      token
    );
    const newCommit = assertOk(newCommitRes, '创建提交');

    // 4. 快进更新分支引用；force=false 避免覆盖他人提交
    const patchRes = await githubRequest(
      'PATCH',
      '/repos/' + owner + '/' + repo + '/git/refs/heads/' + encodeURIComponent(branch),
      { sha: newCommit.sha, force: false },
      token
    );
    assertOk(patchRes, '更新分支引用');

    const resultFiles = entries.map(function (item) {
      return { path: item.path, html_url: fileUrl(owner, repo, branch, item.path) };
    });
    return {
      ok: true,
      owner: owner,
      repo: repo,
      branch: branch,
      atomic: true,
      files: resultFiles,
      htmlUrl: resultFiles[0].html_url,
      repoUrl: 'https://github.com/' + owner + '/' + repo,
      readmeUrl: 'https://github.com/' + owner + '/' + repo + '#readme',
      commitUrl: newCommit.html_url || ('https://github.com/' + owner + '/' + repo + '/commit/' + newCommit.sha),
      commitSha: newCommit.sha
    };
  } catch (err) {
    console.error('[publishToGithub] failed:', err && err.message);
    return { ok: false, error: err && err.message ? err.message : '发布失败' };
  }
};
