# 890 Agent 桌面开发和分发

Windows 安装包默认在源码所在卷的 `890-build-stage` 临时目录生成。若该卷根目录受限，可令 `AGENT890_WINDOWS_STAGE_DIR` 指向可写的专用构建目录，放在用户主目录和源码检出目录之外。打包验收会逐份检查 V8 缓存是否含本机用户路径或源码路径，正常结束后自动清理本次 staging。

## 开发机和包体

开发测试使用 README 的独立数据目录及 `--no-seed` 参数。客户安装包从干净检出构建，沿用桌面打包脚本的 staging 步骤，只放运行时需要的文件。用户的历史记录、素材库、API 密钥、开发依赖、Git 历史、调试日志和历次安装包留在包外。安装版升级验收用专门的测试账户或设备，避免覆盖开发机的日常安装和数据。

本次基线的 Windows x64 上游安装包为 395,318,896 字节（约 377 MiB）。用同平台、同架构、同打包选项比较每次产生的安装包和解包体积。发现体积增长时检查重复携带的运行时、模型、媒体或调试文件。开发机保留当前工作产物，过期测试产物可按次回收； pnpm 内容寻址存储可跨版本复用。源码内的 .repos 是上游跟踪的参考代码，加入 .gitignore 不会使其脱离版本控制。

## GitHub 开源

源码、锁文件、图标和许可声明进入 890 自己的 GitHub 仓库。上游仓库作为 upstream 跟踪。正式发布采用版本标签；安装包、差分索引和更新清单作为发布产物。公开之前核对 Git 索引及候选安装包，避免发布本机凭据、开发记录和签名证书，并将打包发布配置指向自有账号。源代码公开与同步客户更新分别操作。

## 公开源码的日常维护

以本仓库 main 为公开源码主线。每项改动从 main 建分支，按功能提交代码、测试和必要的 README 改动。合并前核对差异、相关测试、许可声明和敏感信息。同步上游时使用独立分支，记录上游版本，验证中文界面、无项目聊天、本地 Git 和已有配置后再合并。

源码推送与桌面升级分别进行。日常维护不打发行标签。只有明确决定发布客户版时，才使用经验证的源码提交构建候选、编写中文更新说明，并按下节验收后更新相应渠道。公开版部署脚本从环境变量 AGENT890_PUBLISH_HOST、AGENT890_DEPLOY_IDENTITY 和 AGENT890_MIRROR_URL 读取部署设置。

## 国内客户内测与正式更新

构建安装包时设置 `AGENT890_DESKTOP_UPDATE_URL`，使用国内客户能匿名访问的 HTTPS 更新目录。同一批内测用户的每一版都指向该目录；把正式版放在独立的稳定目录。两个目录各自发布同名清单，Windows 读取 `latest.yml`，macOS 读取 `latest-mac.yml`。多架构共用一个目录时应先合并该平台的清单，或给各架构分配各自的更新目录。GitHub 源码同步独立进行。

1. 内测安装包使用递增版本号，例如 `0.1.13-dev.1` 升至 `0.1.13-dev.2`。这类安装包提供「设置 → API 设置」。同基线的 `0.1.13` 高于两个内测版本。要把内测用户转为正式用户，先确认正式版的凭据和账户方案可用，再把指向稳定目录的正式安装包发布到原内测目录，更新原内测清单。用户安装该版后会从稳定目录获取后续更新。早期未配置更新地址的安装包需要先安装一次带地址的版本。
2. Windows 使用同一发布者签名的 NSIS 安装包。安装后检查 `resources/app-update.yml` 中的 HTTPS 地址、单段 Range 设置 `useMultipleRangeRequest: false` 及签名发布者。Mac 使用 Developer ID 签名并公证，分别验证目标架构；DMG 供首次安装，应用更新使用配套 ZIP。签名证书、上传凭据和 API 密钥保存在包外。
3. **先传带版本号的文件，最后更新清单。** 上传安装包、Mac ZIP 和对应的 `.blockmap` 到清单所引用的位置，从国内无代理网络匿名回读，核对大小和清单的 SHA‑512，再上传相应平台的新清单。版本文件可长缓存，清单应短缓存或每次重新验证。差分下载使用单段字节范围，差分不可用时可回退为完整文件。
4. 在已安装的旧版上验证检查更新、下载、重启、版本号和原有聊天、附件、已保存凭据。断网后恢复再试，确认同版本不重复提示。Windows 和 Mac 分别用真实安装包走完升级流程，记录每个已验证的平台、架构与版本。保留上一版清单和安装包；撤回异常清单后，已升级用户通过更高的修复版本恢复。

### 官网 Windows x64 内测发布

内测包的 `AGENT890_DESKTOP_UPDATE_URL` 使用官网目录 `https://890agent.com/updates/desktop/beta/windows-x64/`。每次公开新的二进制文件都要递增版本号，例如从 `0.1.13-dev.2` 升至 `0.1.13-dev.3`。将新版本的安装包、同名 `.exe.blockmap` 和 `latest.yml` 放在同一候选目录。

客户版更新说明采用上游发布工作流的 `release-notes.md`。将本版确认的中文文案放在候选目录的同名 UTF-8 文件中，每行一条，可使用 Markdown 列表。校验候选时，发布脚本复用上游的发布说明格式，将正文放入国内更新清单的 `releaseNotes`。桌面端从同一清单读取版本号和 `releaseDate`，在左下角的更新入口显示相对时间和更新内容。

从 Windows 开发机上的仓库根目录运行下面两条 PowerShell 命令。示例使用本机 `0.1.13-dev.2` 候选目录。后续发布时把目录和版本号换成当次候选值。

```powershell
.\scripts\publish-windows-beta.ps1 -Directory '..\开发成果\890-Agent-桌面内测\0.1.13-dev.2\windows-x64' -Version '0.1.13-dev.2'
.\scripts\publish-windows-beta.ps1 -Directory '..\开发成果\890-Agent-桌面内测\0.1.13-dev.2\windows-x64' -Version '0.1.13-dev.2' -Publish
```

第一条命令核对清单、安装包内嵌版本、文件名、大小、SHA-512 和差分索引。第二条命令通过部署机上已配置的 SSH 身份暂存并上传版本文件，从公网直连核对安装包、差分索引和单段 Range 响应，然后一次切换更新清单和固定下载入口。脚本在两项公开入口均通过回读后输出 `Published and verified`。连接中断时可对同一候选重跑第二条命令。已公开的同版本文件受到内容校验保护，低于当前内测版本的清单也会被拒绝。

使用上海下载线路时，先把带版本号的 Windows 安装包及其同名 .blockmap 上传至上海专用存储桶 890agent-desktop-releases-1310714116，并为这两个发行文件开启公开读取。发布命令追加 -ShanghaiMirror，将校验上海文件，再切换官网入口。官网继续提供 latest.yml。要为某一版恢复香港下载，可移除服务器该版本 .releases/<版本> 目录内的 .shanghai 标记。

发布验证成功后，把固定下载链接发给首次安装的 Windows x64 客户。后续发布继续使用同一链接，已安装该内测版的客户可以在应用内获取更新。[下载 890 Agent Windows x64 内测版](https://890agent.com/updates/desktop/beta/windows-x64/download.exe)

## Windows 和两种 Mac 的内测维护

一个内测版本对应一个源码提交和一份中文更新说明。共用的聊天、技能库和连接器逻辑改一次。涉及本机可执行文件、系统权限和安装升级的改动，分别检查 Windows x64、Mac arm64 和 Mac x64。为每个包记录版本、提交、目标架构和最终文件的 SHA-256。某个平台重试时继续使用同一提交；如果改了源码，将所有拟作为同版分发的候选从新提交重建。

1. 从经凭据检查的候选创建构建分支，例如 `build/internal-mac/1.0.0-dev.2`。分支最后一段是内测版本。两个标准 macOS runner 各自从此次推送的提交生成一个临时签名的 DMG。Windows 使用同一提交和版本，沿用 Windows NSIS 构建及验证流程。
2. 两个 Mac 作业分别挂载自己的 DMG，检查应用签名、内嵌版本、应用及引擎的 CPU 架构，再运行内置引擎。GitHub Actions 仅保存三天的加密 DMG 和校验文件。仓库变量 `INTERNAL_DMG_CERT` 只放接收方的 PEM 公钥证书。保管私钥的内测负责人使用 `openssl cms -decrypt -binary -inform DER -in 文件.dmg.cms -recip 公钥证书.pem -inkey 私钥.pem -out 文件.dmg` 解包，并对照 SHA-256。
3. 内测人员打开「关于本机」看芯片。Apple M 系列使用 arm64，Intel 使用 x64。将 DMG 中的应用拖到「应用程序」。未公证版本第一次打开时可能需要在系统设置中对已核实来源的应用点「仍要打开」。受管理设备遵循公司的安装策略。
4. 本次国内测试版在 Windows x64、Mac arm64 和 Mac x64 均通过整体验收后一起发布。Windows 沿用应用内更新。两种 Mac 沿用 GitHub Actions 临时签名 DMG，通过官网按芯片手动下载安装。分别验证全新安装和覆盖旧版后能启动、原有项目可打开，再从官网匿名回读并校验两个 DMG 的 SHA-256。官网升级说明写明 Mac 需要手动下载。仅发布 DMG 时保留原有自动更新清单。

## 在 890 自有 Mac 上构建支持应用内更新的签名包

使用包含当次 890 改动的本地源码。在构建机安装仓库锁定的 Node 和 pnpm、Vite+、Xcode 命令行工具及 Rust。运行 `vp install --frozen-lockfile` 安装依赖，运行 `rustup target add aarch64-apple-darwin x86_64-apple-darwin` 安装两种桌面架构所需的 Rust 目标。可分别在对应架构的 Mac 上运行同一入口。

1. 把 890 所属团队的 **Developer ID Application** 证书及私钥导入构建机钥匙串。用 `xcrun notarytool store-credentials 890-notary` 为本机保存公证凭据。环境变量 `APPLE_TEAM_ID` 填该证书所属的十位团队 ID，`APPLE_KEYCHAIN_PROFILE` 填已保存的配置名称。普通 APIMart 版使用基础 Hardened Runtime 权限。启用网站通行密钥的构建另配与 `com.agent890.desktop` 匹配的 Associated Domains 描述文件。
2. 在仓库根目录分别执行下列命令。每条命令会向 Apple 提交公证，在本地输出目录生成候选文件。输出目录可自行指定。

```sh
export APPLE_KEYCHAIN_PROFILE=890-notary
node scripts/build-macos-beta.mjs 0.1.13-dev.2 arm64 "$HOME/890-releases"
node scripts/build-macos-beta.mjs 0.1.13-dev.2 x64 "$HOME/890-releases"
```

3. 构建程序检查 ZIP 内应用的 Developer ID、架构、公证票据、Gatekeeper 和更新地址，签名 DMG 并附加其独立公证票据，再按最终字节生成差分索引和清单。成功后 `0.1.13-dev.2/mac-arm64/` 与 `0.1.13-dev.2/mac-x64/` 各有五个文件，分别是 DMG、ZIP、两份 `.blockmap` 和 `latest-mac.yml`。
4. 用对应机型验证从 DMG 安装、首次打开及旧版自动升级，分别投放到 `https://890agent.com/updates/desktop/beta/mac-arm64/` 和 `https://890agent.com/updates/desktop/beta/mac-x64/`。先上传版本文件及差分索引并从官网回读验收，再提交新版 `latest-mac.yml`。
5. 官网「Mac · Apple 芯片」使用 `mac-arm64/download.dmg`，「Mac · Intel 芯片」使用 `mac-x64/download.dmg`。每个固定链接随其目录的 `latest-mac.yml` 指向清单中的 DMG，可由服务器读取当前清单后做短缓存重定向，或在同一次上线操作中原子切换该架构的清单和下载别名。上线后验证固定链接的最终文件名、大小和 SHA‑512 与该清单一致。首次对外开放以通过签名及公证验收的实包为准。构建程序只输出本地文件。

### 890 国内版 · 更新提示

配置更新源的 Windows 安装版发现新版本后，可在左下角查看版本号、发布时间和本次更新内容。
