# 学习工坊输出仓库

本仓库存放「学习工坊」小程序根据用户输入生成的学习文章与可运行代码，账号固定为 `ibqy`。

目录约定：

- `articles/`：带 YAML frontmatter 的中文 Markdown 学习文章
- `code/`：按主题分组的示例代码文件

## 已发布内容

| 主题 | 文章 | 代码 |
| --- | --- | --- |
| 微信小程序通过云函数用密钥发布内容到 GitHub | [articles/20261228-wechat-miniprogram-github-publish.md](articles/20261228-wechat-miniprogram-github-publish.md) | [code/wechat-miniprogram-github-publish/](code/wechat-miniprogram-github-publish/) |

## 小程序发布链路

1. 小程序端调用云开发 AI 生成结构化内容（文章 + 代码文件）。
2. 小程序端调用云函数 `publishToGithub`，只传内容与仓库，不传密钥。
3. 云函数从环境变量 `GITHUB_TOKEN` 读取令牌，调用 GitHub Contents API 写入文件。
4. 云函数返回 `html_url`，小程序展示并可复制该地址。

密钥安全要求：`GITHUB_TOKEN` 只配置在云函数环境变量中，不得写入小程序源码或提交到本仓库。
