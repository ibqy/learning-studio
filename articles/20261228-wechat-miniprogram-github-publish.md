---
title: "微信小程序如何用密钥把生成内容发到 GitHub"
summary: "把 PAT 放在云函数环境变量，由云函数调用 GitHub Contents API 写入文章与代码，并返回可查看地址。"
difficulty: "入门"
stack: "微信小程序"
tags: [微信小程序, 云开发, GitHub API]
created: "2026-12-28T11:40:00+08:00"
source: "学习工坊小程序"
---

# 微信小程序如何用密钥把生成内容发到 GitHub

## 学习目标

读完本文，读者应能说明：

1. 为什么小程序客户端不能保存 GitHub 令牌。
2. 如何用云函数作为中继，调用 GitHub Contents API 创建或更新文件。
3. 如何校验路径、分支与账号，并处理常见 HTTP 状态码。

配套源码见本仓库 [code/wechat-miniprogram-github-publish/](../code/wechat-miniprogram-github-publish/)。

## 核心概念

### 为什么密钥要放在云函数

微信小程序代码包会被下载到用户设备，客户端代码中的任何常量都可能被提取。把具备仓库写权限的 GitHub 令牌写进小程序 JS，等于把仓库写权限公开。正确做法是：

- 小程序端只调用自己的云函数，传入主题、内容、目标仓库名；
- 云函数在服务端读取环境变量 `GITHUB_TOKEN`，再请求 GitHub API；
- 令牌不进入小程序代码包，也不出现在前端日志中。

### GitHub Contents API 的关键约束

根据 [GitHub REST API 官方文档 - Repository contents](https://docs.github.com/en/rest/repos/contents)：

- 读取文件：`GET /repos/{owner}/{repo}/contents/{path}`，可用 `ref` 指定分支；
- 创建或更新文件：`PUT /repos/{owner}/{repo}/contents/{path}`；
- `PUT` 请求体必填 `message` 与 `content`，其中 `content` 必须是 Base64 编码；
- 更新已有文件时必填 `sha`，该值来自先前的 `GET` 响应；
- 细粒度令牌写入文件需要 `Contents` 仓库权限（write）；
- 单个文件内容超过 1 MB 时该端点不再支持完整写入。

因此，云函数的写文件流程必须是「先 GET 取 sha（404 表示新建）→ 再 PUT 提交」，且多个文件应串行执行，避免并发冲突。

## 分步实现

### 第 1 步：小程序端封装云函数调用

`utils/github.js` 固定账号为 `ibqy`，只传内容与仓库信息：

```js
const { GITHUB_OWNER, DEFAULT_REPO, DEFAULT_BRANCH } = require('./config');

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
      files: files
    }
  }).then(function (res) {
    const r = res && res.result;
    if (!r || !r.ok) throw new Error((r && r.error) || '发布失败');
    return r;
  });
}
```

完整版本见 [utils/github.js](../code/wechat-miniprogram-github-publish/utils/github.js)。

### 第 2 步：云函数读取令牌并校验输入

云函数 [index.js](../code/wechat-miniprogram-github-publish/cloudfunctions/publishToGithub/index.js) 只依赖 Node.js 内置 `https`，无需安装第三方包：

- 从 `process.env.GITHUB_TOKEN` 读取令牌；未提供时直接返回明确错误，不发起网络请求。
- 校验 `owner` 必须等于固定账号 `ibqy`，仓库名与分支只允许安全字符。
- 文件路径必须以 `articles/`、`code/` 或 `notes/` 开头，禁止 `..` 与 `//`，防止路径穿越写到 `.github/workflows` 等敏感目录。
- 单个文件超过 1 MB 时拒绝提交，与 GitHub Contents API 限制保持一致。

### 第 3 步：串行写入并返回地址

对每个文件：

1. `GET /repos/{owner}/{repo}/contents/{encodedPath}?ref={branch}`：200 时取 `sha`，404 时视为新建，其余状态码按错误处理。
2. `PUT /repos/{owner}/{repo}/contents/{encodedPath}`：请求体包含 `message`、`branch`、Base64 编码后的 `content`，以及（更新时的）`sha`。
3. 从响应中取 `content.html_url` 返回给小程序，用户复制后在浏览器打开即可查看。

### 第 4 步：配置令牌

在云开发控制台为云函数 `publishToGithub` 设置环境变量 `GITHUB_TOKEN`，值为具备目标仓库 `Contents: Read and write` 权限的 fine-grained PAT。创建令牌时只授权需要发布的仓库，不授予全账号仓库权限。

## 常见错误与边界

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 401 Unauthorized | 令牌无效或过期 | 在云开发控制台轮换 `GITHUB_TOKEN` |
| 403 Forbidden | 令牌缺少仓库 Contents 写权限，或目标仓库不存在且令牌无建仓权限 | 检查 fine-grained PAT 的仓库与权限范围，并预先创建目标仓库 |
| 404 Not Found | 仓库或分支不存在 | 确认仓库名与分支名，注意新建仓库默认分支可能是 `main` 或 `master` |
| 409 Conflict | 同一文件被并发修改 | 云函数内串行写文件，失败后重试 |
| 路径被拒绝 | 路径含 `..` 或不以允许目录开头 | 由调用方生成 `articles/<slug>.md` 一类安全路径 |

需要特别注意：小程序端不能通过 `wx.request` 直接调用 `api.github.com`，除域名白名单限制外，更核心的风险是密钥暴露；云函数中转是必要边界。

## 验证清单

1. 使用 `checkConfig` 动作确认云函数已读到 `GITHUB_TOKEN`，且响应中不包含令牌明文。
2. 提交一篇 `articles/` 下的 Markdown，打开返回的 `html_url` 确认内容可见。
3. 再次提交同名路径，确认云函数携带 `sha` 成功更新，而不是返回 422。
4. 传入 `owner` 非 `ibqy` 或含 `../` 的路径，确认云函数拒绝请求。
5. 移除令牌后调用发布，确认返回可读的配置错误而不是未捕获异常。

## 延伸阅读

- [GitHub REST API - Repository contents](https://docs.github.com/en/rest/repos/contents)
- 本仓库源码：[cloudfunctions/publishToGithub/index.js](../code/wechat-miniprogram-github-publish/cloudfunctions/publishToGithub/index.js)、[utils/github.js](../code/wechat-miniprogram-github-publish/utils/github.js)
