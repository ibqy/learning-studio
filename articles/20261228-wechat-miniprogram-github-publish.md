---
title: "微信小程序如何用密钥把生成内容发到 GitHub"
summary: "把 PAT 放在云函数环境变量，用 Git Data API 一次原子提交写入文章、代码与索引，并返回可查看地址。"
difficulty: "入门"
stack: "微信小程序"
tags: ["微信小程序", "云开发", "GitHub API"]
created: "2026-12-28T11:45:00+08:00"
source: "学习工坊小程序"
---

# 微信小程序如何用密钥把生成内容发到 GitHub

## 学习目标

读完本文，读者应能说明：

1. 为什么小程序客户端不能保存 GitHub 令牌。
2. 如何用云函数作为中继，以单次原子提交写入多个文件并同步 README 索引。
3. 如何通过仓库白名单、调用者白名单与路径校验收敛写权限。

配套源码见本仓库 [code/wechat-miniprogram-github-publish/](../code/wechat-miniprogram-github-publish/)。

## 核心概念

### 密钥边界

微信小程序代码包会被下载到用户设备，客户端代码中的任何常量都可能被提取。把具备仓库写权限的 GitHub 令牌写进小程序 JS，等于把仓库写权限公开。正确做法是：

- 小程序端只调用自己的云函数，传入主题、内容、目标仓库名；
- 云函数在服务端读取环境变量 `GITHUB_TOKEN`，再请求 GitHub API；
- 令牌不进入小程序代码包，也不出现在前端日志中。

### Contents API 与 Git Data API 的取舍

[GitHub REST API - Repository contents](https://docs.github.com/en/rest/repos/contents) 提供了最简单的写文件方式：

- `GET /repos/{owner}/{repo}/contents/{path}` 读取文件与 `sha`；
- `PUT /repos/{owner}/{repo}/contents/{path}` 创建或替换文件，`message` 与 Base64 编码的 `content` 必填，更新已有文件时 `sha` 必填。

但 Contents API 每次 `PUT` 只生成一个提交。一次发布如果包含文章、两个代码文件和 README 索引，会产生多次提交，中途失败会留下半成品状态。

[Git Data API](https://docs.github.com/en/rest/git/trees) 解决了这个问题。基于 `base_tree` 创建一棵新树，再创建一次提交并快进更新分支引用，所有文件在同一提交中生效：

1. `GET /repos/{owner}/{repo}/git/ref/heads/{branch}` 获取当前提交 SHA；
2. `GET /repos/{owner}/{repo}/git/commits/{sha}` 获取该提交的 `tree.sha`；
3. `POST /repos/{owner}/{repo}/git/trees` 传入 `base_tree` 与 `tree` 条目（`path`、`mode: "100644"`、`type: "blob"`、`content`），生成新树；
4. `POST /repos/{owner}/{repo}/git/commits` 传入 `message`、`tree`、`parents`，生成新提交；
5. `PATCH /repos/{owner}/{repo}/git/refs/heads/{branch}` 传入 `sha` 且 `force: false`，快进更新分支。

`base_tree` 保证未改动的文件不会丢失；`force: false` 保证不会覆盖他人的并发提交；细粒度 PAT 需要目标仓库 `Contents` 读写权限（write）。

## 分步实现

### 第 1 步：小程序端只传内容，不传密钥

`utils/github.js` 固定账号为 `ibqy`，封装 `checkConfig` 与 `publish`：

```js
function publish(payload) {
  const files = Array.isArray(payload.files) ? payload.files : [];
  if (!files.length) return Promise.reject(new Error('没有可发布的文件'));
  return wx.cloud.callFunction({
    name: 'publishToGithub',
    data: {
      action: 'publish',
      owner: GITHUB_OWNER,
      repo: payload.repo || DEFAULT_REPO,
      branch: payload.branch || DEFAULT_BRANCH,
      title: payload.title,
      files: files
    }
  }).then(function (res) {
    const r = res && res.result;
    if (!r || !r.ok) throw new Error((r && r.error) || '云函数返回异常');
    return r;
  });
}
```

完整版本见 [utils/github.js](../code/wechat-miniprogram-github-publish/utils/github.js)。

### 第 2 步：把长文本生成拆成三段

把整篇文章与代码塞进一个 JSON 字符串，容易因模型未转义换行或引号而解析失败，也容易触发单次输出截断。本项目把生成拆成三步：

1. 规划：只返回小体积 JSON（`title`、`summary`、`tags`、`outline`、`files`）。
2. 文章：按规划输出纯 Markdown，不再嵌套 JSON。
3. 代码：逐个文件输出纯代码，再统一去掉可能包裹的代码围栏。

前缀 YAML frontmatter 中字符串统一做转义，避免标题里的引号或反斜杠破坏 YAML。完整实现见 [utils/ai.js](../code/wechat-miniprogram-github-publish/utils/ai.js)。

### 第 3 步：云函数收敛权限并做原子提交

云函数 [index.js](../code/wechat-miniprogram-github-publish/cloudfunctions/publishToGithub/index.js) 只依赖 Node.js 内置 `https`，并做以下约束：

- 账号固定 `ibqy`；仓库必须在 `ALLOWED_REPOS` 列表内（默认仅 `learning-studio`）。
- 文件路径只允许 `articles/`、`code/`、`notes/` 开头，禁止 `..` 与 `//`，防止写到 `.github/workflows` 等敏感目录。
- 单文件上限 256 KB、单次发布上限 512 KB、最多 6 个文件，与 GitHub API 限制对齐。
- 可选 `ALLOWED_OPENIDS`：配置后通过 `wx-server-sdk` 的 `cloud.getWXContext().OPENID` 校验调用者；未安装 SDK 时直接拒绝发布，而不是放行。
- `README.md` 的索引区由成对标记包裹，云函数在提交前读取现有 README 并幂等替换该区间，再一起放入同一棵树。

### 第 4 步：配置令牌

在云开发控制台为云函数 `publishToGithub` 设置环境变量 `GITHUB_TOKEN`，值为仅授权目标仓库、具备 `Contents: Read and write` 权限的 fine-grained PAT。如需 OPENID 白名单，在云函数目录安装 `wx-server-sdk` 后设置 `ALLOWED_OPENIDS`，再上传云函数。

## 常见错误与边界

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 401 Unauthorized | 令牌无效或过期 | 轮换 `GITHUB_TOKEN` |
| 403 Forbidden | 令牌缺少仓库 Contents 写权限，或触发限流 | 检查 fine-grained PAT 的仓库与权限范围 |
| 404 Not Found | 仓库或分支不存在 | 确认仓库名与分支名 |
| 409 Conflict | 分支被并发修改 | `force=false` 保护下重试，勿强制覆盖 |
| 422 Validation failed | 文件路径、内容或大小不合规 | 检查校验规则与 GitHub 限制 |
| 路径被拒绝 | 路径含 `..` 或不以允许目录开头 | 由调用方生成 `articles/<slug>.md` 一类安全路径 |

需要注意：`wx.request` 直接调用 `api.github.com` 除域名白名单限制外，核心风险仍是密钥暴露；云函数中转是必要边界。Git Data API 的 `GET ref → GET commit → POST tree → POST commit → PATCH ref` 属于有依赖顺序的写操作，必须串行执行。

## 验证清单

1. 调用 `checkConfig`，确认响应包含 `configured`、`allowedRepos`、`restricted`，且不含令牌明文。
2. 一次提交文章 + 代码，确认返回的 `commitUrl` 下只产生一个提交，且 README 索引同步更新。
3. 对同一路径再次发布，确认是在原 `base_tree` 上更新，仓库其他文件未丢失。
4. 传入非白名单仓库、`owner` 非 `ibqy`、含 `../` 的路径或超 256 KB 的文件，确认云函数拒绝且未发出任何写请求。
5. 配置 `ALLOWED_OPENIDS` 但不安装 `wx-server-sdk`，确认云函数拒绝发布；安装并配置后，确认非白名单用户被拒绝。
6. 移除令牌后调用发布，确认返回可读的配置错误而不是未捕获异常。

## 延伸阅读

- [GitHub REST API - Repository contents](https://docs.github.com/en/rest/repos/contents)
- [GitHub REST API - Git trees](https://docs.github.com/en/rest/git/trees)
- [GitHub REST API - Git commits](https://docs.github.com/en/rest/git/commits)
- [GitHub REST API - Git refs](https://docs.github.com/en/rest/git/refs)
- 本仓库源码：[cloudfunctions/publishToGithub/index.js](../code/wechat-miniprogram-github-publish/cloudfunctions/publishToGithub/index.js)、[utils/github.js](../code/wechat-miniprogram-github-publish/utils/github.js)、[utils/ai.js](../code/wechat-miniprogram-github-publish/utils/ai.js)
