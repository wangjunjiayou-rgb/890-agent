---
name: presentation
description: 做中文可编辑 PowerPoint 或离线网页演示，也可将既有 PPT 转成网页。
---

# 一键做 PPT

以用户最后提供的文件为准，确定逐页标题、结论、数字和配图。经营汇报强调指标与来源；活动复盘强调目标、结果、原因和下一步。用户只说做 PPT 时默认 pptx。新品投屏、动效或网页用 html。网页视觉按 references/frontend.md、references/styles.md 和 references/animations.md 选择，中文使用本机字体。先用用户素材做两种封面预览供挑选，已指定风格时直接生成。
本包 run.cmd pptx "内容.json" "演示.pptx" 生成可编辑文字与嵌入图片。结构为 {"title":"店铺复盘","style":"report","slides":[{"title":"本月成交额","body":["成交额 20 万元","环比增长 8%"],"images":[]}]}。style 可用 launch。图片路径相对于 JSON。原生可编辑表格用每页可选的 table 二维数组。数值写明单位。按 references/ppt-master.md 梳理页面层次。两个格式复用同一份逐页数据。
网页模式用 run.cmd html "内容.json" "演示.html"。已有定稿时直接 run.cmd html "定稿.pptx" "演示.html"，复用幻灯片顺序、文本、嵌入位图。用 inspect 查看提取内容，遇到图表、SmartArt、媒体或复杂母版时核对源稿，说明无法迁移的对象，在必要时请用户提供该页静态图。可按用户选择的预览修改 HTML 局部样式，所有素材内嵌，不引用 CDN、在线字体或远程脚本。最后给出本机可点击的文件链接；生成 PPT 后告诉用户可在同一会话继续生成网页演示版。
