<p align="center"><img src="./assets/prod/logo.svg" width="80" height="80" alt="890 Agent Logo" /></p>

<h1 align="center">890 Agent</h1>
<p align="center">面向国内用户的开源桌面 AI 工作台。在自己的电脑上处理文件、查看改动、创作图片和视频。</p>
<p align="center"><a href="https://github.com/wangjunjiayou-rgb/890-agent/releases/download/v1.0.0-dev.1/890-Agent-1.0.0-dev.1-x64.exe"><strong>下载 Windows x64 内测版</strong></a> · <a href="https://github.com/wangjunjiayou-rgb/890-agent/releases/tag/v1.0.0-dev.1">1.0.0-dev.1 更新说明</a> · <a href="#开始使用">使用说明</a></p>

<p align="center"><img src="./.github/readme/890-desktop.png" width="100%" alt="890 Agent 中文桌面界面，无项目新聊天" /></p>

890 Agent 基于 T3 Code v0.1.13 的源码二次开发，由 890 独立维护，是与 T3 Tools 无隶属或背书关系的非官方衍生项目。[上游项目与版本](https://github.com/pingdotgg/t3code/releases/tag/v0.1.13)

## 为什么做 890 Agent

890 Agent 是我们在 T3 Code 的基础上做出来的。很感谢 T3 团队愿意把源码公开，也感谢一路上那些把代码和经验分享出来的人。我们能动手做 890，就是因为有人先把他们做好的东西放在网上，让素不相识的人也能拿来学、拿来改。

我们想把它做给谁用呢？比如，一个朋友想把手里的一张产品图做成短视频。他知道自己想要什么，可光是打开 GitHub、照着英文说明装工具，就够他折腾半天。我们希望他打开 890，把图拖进来，说一句「帮我把这张图做成短视频」，就能开始。我们做中文界面、把常用功能放进聊天里，都是为了让这一步更容易些。

我们也想把这份方便传下去。890 的源码免费开放。你觉得顺手，就拿去用。要是有个地方不合你的习惯，也欢迎你改，换上自己的名字，做成你和身边的人更喜欢的样子。哪天有人在 890 的基础上，做出了一个我们都没想到的小工具，那会是一件很让人高兴的事。

## 国内版改了什么

- **本地项目**　点「添加项目」选择电脑上的文件夹。只想聊几句时，在首页点「新聊天」，即可进入「无项目」会话。
- **查看文件改动**　打开本地 Git 项目后，在「更改」里选择文件，逐项查看增删内容。查看本地差异无需登录 GitHub。
- **图片和视频**　在聊天里描述想生成的画面，也可以附上参考图。生成的文件保存在工作目录的 890-media 文件夹，重新打开聊天后可以查询上次的生成任务。
- **更新提示**　配置更新源的 Windows 安装版发现新版本后，可在左下角查看版本号、发布时间和本次更新内容。

## 开始使用

桌面开发版首次打开即进入中文工作台，可选择本地项目或直接新建聊天。在「设置 → API 设置」保存自己的模型服务访问密钥并测试连接。密钥保存在本机的系统凭据库。模型调用费用按所接服务的规则计算。聊天默认使用 GPT‑6 Luna（重度），也可选择 GPT‑6.2 Sol 或 GPT‑6.2 Astra。

在聊天里可以直接要求生成图片或视频，也可以附上参考图，例如「把这张图做成一段短视频」。默认生图模型为 `gpt-image-2.6-ext`，默认视频模型为 `seedance-2-5-flash`。要使用其他支持的图像或视频模型，在消息里写明模型名即可。生成结果保存在当前工作目录的 `890-media` 文件夹。重新打开聊天后，可以要求「查询上次的生成任务」取回结果。

开发启动和安装包构建会准备对应平台的智能体引擎，首次准备需要联网。无限画布属于后续规划。

## 开发

使用 package.json 指定的 Node.js 和 pnpm 版本，在仓库根目录安装依赖。Windows 上可双击「启动 890 Agent 开发版.cmd」。手动启动时为本仓库指定独立的数据目录，避免将个人历史带入测试环境。

```powershell
pnpm install --frozen-lockfile
$devData = Join-Path $env:LOCALAPPDATA '890-Agent-Dev\runtime'
pnpm run dev:desktop --home-dir $devData --no-seed
```

[开发环境和构建说明](docs/operations/00_development.md) · [源码、安装包与国内更新](docs/operations/890-distribution.md)

## 开源许可

本项目源码沿用上游的 [MIT 许可证](LICENSE)。你可以将源码用于商业项目，也无需在产品界面为 890 额外署名。分发源码或其重要部分时，请保留原有版权和许可声明。上游品牌的使用范围见[商标政策](TRADEMARK.md)。第三方组件的许可文件见 [third-party-licenses](third-party-licenses/)。
