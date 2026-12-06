---
name: shop-report
description: 用订单及退款文件做日报、周报、月报，生成可核查的 Excel。
---

# 店铺经营报表

先读取用户给的附件。用本包的 run.cmd inspect "文件路径" 查看首个表头和前几行，第二个可选参数为工作表名。其他分析方法参考 references/minimax.md。
运行 run.cmd "配置.json" "新报表.xlsx"。生成 UTF-8 JSON，格式如下：
```json
{"start":"2026-11-01","end":"2026-11-30","orders":{"file":"订单.xlsx","columns":{"id":"订单号","date":"支付时间","amount":"实付金额","sku":"商品编码","status":"交易状态"},"amountScope":"line","statuses":["已支付","交易成功"]},"refunds":{"file":"退款.csv","columns":{"id":"订单号","refundId":"退款单号","date":"退款成功时间","amount":"退款金额"}}}
```
配置里的路径使用绝对路径。按实际表头和数据判定日期、状态、币种和金额口径，删除不存在的可选列。订单号按文本处理；如 Excel 中的长单号已经失真，向用户索要文本格式导出表。整单实付额在多个商品上重复时用 order，分摊到每个商品行的金额用 line。退款按实际到账日期筛选。无退款表时省略 refunds。缺少关键字段或日期范围不清时只问必要信息。摘要使用脚本返回的数字，列出待核对行。
