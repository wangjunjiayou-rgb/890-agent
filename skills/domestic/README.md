# 国内测试版技能包

技能库和无项目聊天共用 `packages/contracts/src/domesticSkills.ts` 中的技能标识。每个技能有独立的说明与版本文件。办公脚本在开发机打包，将依赖和第三方许可随技能交付。PowerPoint 和网页演示使用同一个 presentation 包。

在本目录执行 `npm ci --ignore-scripts` 安装构建依赖。运行 `node --test office-tools.test.cjs` 核对报表计算和演示文件转换。

从仓库根目录构建测试包，参数依次为输出目录、上游固定版本缓存、签名私钥文件和包版本。例如在 PowerShell 中：

```powershell
node skills/domestic/build.mjs .generated/domestic-skills-test artifacts/qa/reports/domestic-skills/build/source-cache "$env:USERPROFILE/.ssh/890-skill-test-ed25519.pem" 1.0.1
```

输出为独立压缩包和签名目录。桌面端内置对应的 Ed25519 公钥，先校验目录，再校验每个包的 SHA-256 和长度。上架新版本前递增版本、核对依赖和第三方许可。将测试包放到专用下载目录时执行：

```powershell
./scripts/stage-domestic-skills.ps1 -Directory .generated/domestic-skills-test
```

下载路径为 `/updates/desktop/beta/skills-v1/`。测试技能上架与发布桌面安装包是两个独立操作。私钥保留在维护机上。
