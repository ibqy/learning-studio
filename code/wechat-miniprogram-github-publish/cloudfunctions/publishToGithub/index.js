// 云函数：把学习内容发布到固定 GitHub 账号 ibqy
// 依赖：仅 Node.js 内置 https，无需 npm install
// 环境变量：GITHUB_TOKEN（必需，具备目标仓库 Contents 读写权限的 fine-grained PAT）
//           GITHUB_OWNER（可选，默认 ibqy）；默认仓库与分支见小程序 utils/config.js
const https = require('https');

const DEFAULT_OWNER = process.env.GITHUB_OWNER || 'ibqy';
const DEFAULT_REPO = 'learning-studio';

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
  if (!v || !/^[A-Za-z0-9._-]+$/.test(v) || v === '.' || v === '..') {
    throw new Error(label + ' 只支持英文字母、数字、点、下划线和短横线');
  }
  return v;
}

function safeBranch(s) {
  const v = typeof s === 'string' ? s.trim() : '';
  if (!v || !/^[A-Za-z0-9._/-]+$/.test(v) || v.indexOf('..') >= 0) {
    throw new Error('分支名不合法');
  }
  return v;
}

// 只允许 articles/、code/、notes/ 三类路径，禁止路径穿越与根目录写入
function safePath(s) {
  const v = typeof s === 'string' ? s.trim().replace(/^\/+/, '') : '';
  if (v.length > 180 || v.indexOf('..') >= 0 || v.indexOf('//') >= 0) {
    throw new Error('文件路径不合法');
  }
  if (!/^(articles|code|notes)\/[A-Za-z0-9._/-]+$/.test(v)) {
    throw new Error('文件路径必须以 articles/、code/ 或 notes/ 开头，且只含安全字符');
  }
  return v;
}

function apiError(status, data) {
  const msg = data && data.message ? data.message : ('HTTP ' + status);
  if (!status) return 'GitHub API 无响应：' + (data && data.message ? data.message : '网络错误');
  if (status === 401) return 'GitHub 令牌无效或已过期，请更新云函数环境变量 GITHUB_TOKEN';
  if (status === 403) return 'GitHub 权限不足或触发限流：' + msg;
  if (status === 404) return '仓库或分支不存在，请先在账号下创建仓库：' + msg;
  return 'GitHub API 返回 ' + status + '：' + msg;
}

async function upsertFile(owner, repo, branch, file, token) {
  const path = safePath(file.path);
  const content = typeof file.content === 'string' ? file.content : '';
  if (!content) throw new Error('文件内容不能为空：' + path);
  if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
    throw new Error('单个文件超过 1MB 限制：' + path);
  }

  const enc = encodeURIComponent(path);
  const getRes = await githubRequest(
    'GET',
    '/repos/' + owner + '/' + repo + '/contents/' + enc + '?ref=' + encodeURIComponent(branch),
    null,
    token
  );
  let sha = null;
  if (getRes.status === 200 && getRes.data && getRes.data.sha) {
    sha = getRes.data.sha;
  } else if (getRes.status !== 404) {
    throw new Error(apiError(getRes.status, getRes.data));
  }

  const body = {
    message: 'feat: publish learning content - ' + path,
    content: Buffer.from(content, 'utf8').toString('base64'),
    branch: branch
  };
  if (sha) body.sha = sha;

  const putRes = await githubRequest(
    'PUT',
    '/repos/' + owner + '/' + repo + '/contents/' + enc,
    body,
    token
  );
  if (putRes.status !== 200 && putRes.status !== 201) {
    throw new Error(apiError(putRes.status, putRes.data));
  }

  return {
    path: path,
    html_url: putRes.data && putRes.data.content && putRes.data.content.html_url,
    commit_url: putRes.data && putRes.data.commit && putRes.data.commit.html_url
  };
}

exports.main = async function (event) {
  const e = event || {};
  const token = process.env.GITHUB_TOKEN || '';

  if (e.action === 'checkConfig') {
    return {
      ok: true,
      action: 'checkConfig',
      owner: DEFAULT_OWNER,
      defaultRepo: DEFAULT_REPO,
      configured: !!token
    };
  }

  if (e.action !== 'publish') {
    return { ok: false, error: '未知操作：' + String(e.action || '') };
  }
  if (!token) {
    return { ok: false, error: '云函数未配置 GITHUB_TOKEN，请先在云开发控制台设置该环境变量' };
  }

  const owner = safeSegment(e.owner || DEFAULT_OWNER, '账号');
  if (owner !== DEFAULT_OWNER) {
    return { ok: false, error: '发布账号固定为 ' + DEFAULT_OWNER + '，不接受其他账号' };
  }
  const repo = safeSegment(e.repo || DEFAULT_REPO, '仓库名');
  const branch = safeBranch(e.branch || 'main');
  const files = Array.isArray(e.files) ? e.files : [];
  if (!files.length || files.length > 8) {
    return { ok: false, error: '一次发布需要 1 到 8 个文件' };
  }

  try {
    const results = [];
    for (let i = 0; i < files.length; i++) {
      results.push(await upsertFile(owner, repo, branch, files[i], token));
    }
    return {
      ok: true,
      owner: owner,
      repo: repo,
      branch: branch,
      files: results,
      htmlUrl: results[0] && results[0].html_url,
      commitUrl: results[0] && results[0].commit_url
    };
  } catch (err) {
    console.error('[publishToGithub] failed:', err && err.message);
    return { ok: false, error: err && err.message ? err.message : '发布失败' };
  }
};
