# 学习工坊输出仓库

本仓库存放「学习工坊」小程序根据用户输入生成的学习文章与可运行代码，账号固定为 `ibqy`。

目录约定：

- `articles/`：带 YAML frontmatter 的中文 Markdown 学习文章
- `code/`：按主题分组的示例代码文件

## 已发布内容

<!-- LEARNING_STUDIO_INDEX_START -->
| 主题 | 文章 |
| --- | --- |
| 微信小程序如何用密钥把生成内容发到 GitHub | [articles/20261228-wechat-miniprogram-github-publish.md](articles/20261228-wechat-miniprogram-github-publish.md) |
<!-- LEARNING_STUDIO_INDEX_END -->

## 小程序发布链路

1. 小程序端分三段调用云开发 AI：规划结构 → 撰写文章 → 逐文件生成代码，避免长 JSON 转义失败。
2. 小程序端调用云函数 `publishToGithub`，只传内容与仓库，不传密钥。
3. 云函数从环境变量 `GITHUB_TOKEN` 读取令牌，通过 Git Data API 以单次原子提交写入文章、代码与 README 索引。
4. 云函数返回文章地址、仓库地址与提交地址，小程序展示并可复制。

密钥安全要求：`GITHUB_TOKEN` 只配置在云函数环境变量中，不得写入小程序源码或提交到本仓库；可选配置 `ALLOWED_REPOS` 与 `ALLOWED_OPENIDS` 进一步限定仓库与调用者。
