// GitHub 发布封装 —— 固定账号 ibqy，令牌只存在于云函数环境变量
// 客户端只传内容与目标仓库，所有 HTTP 请求由 cloudfunctions/publishToGithub 执行
const { GITHUB_OWNER, DEFAULT_REPO, DEFAULT_BRANCH } = require('./config');

function ensureCloud() {
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.reject(new Error('云开发未初始化，请在微信开发者工具中打开并配置云环境'));
  }
}

function checkConfig() {
  return ensureCloud() || wx.cloud.callFunction({
    name: 'publishToGithub',
    data: { action: 'checkConfig' }
  }).then(function (res) {
    const r = res && res.result;
    if (!r || !r.ok) throw new Error((r && r.error) || '无法读取发布配置');
    return r;
  });
}

function publish(payload) {
  const p = payload || {};
  const files = Array.isArray(p.files) ? p.files : [];
  if (!files.length) return Promise.reject(new Error('没有可发布的文件'));

  return ensureCloud() || wx.cloud.callFunction({
    name: 'publishToGithub',
    data: {
      action: 'publish',
      owner: GITHUB_OWNER,
      repo: str(p.repo || DEFAULT_REPO),
      branch: str(p.branch || DEFAULT_BRANCH),
      title: str(p.title),
      message: str(p.message),
      files: files
    }
  }).then(function (res) {
    const r = res && res.result;
    if (!r || !r.ok) throw new Error((r && r.error) || '发布失败');
    return r;
  });
}

function str(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

module.exports = { checkConfig, publish, GITHUB_OWNER, DEFAULT_REPO, DEFAULT_BRANCH };
