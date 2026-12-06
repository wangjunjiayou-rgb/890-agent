"""SellerSprite MCP-only skill metadata shared by the cross-border runtime."""

from __future__ import annotations

from typing import Any, Dict, List


def _tool(
    title: str,
    description: str,
    category: str,
    capability: str,
    input_text: str,
    input_field: str = "",
    *,
    profile: str = "product",
    page: bool = False,
    limit: bool = False,
    site: bool = True,
    arguments: Dict[str, Any] | None = None,
    parameters: List[Dict[str, Any]] | None = None,
) -> Dict[str, Any]:
    visible = (["site"] if site else []) + (["page"] if page else []) + (["limit"] if limit else []) + ["note"]
    return {
        "title": title,
        "description": description,
        "primary_category": category,
        "capability": capability,
        "input": input_text,
        "output": description,
        "report_profile": profile,
        "input_field": input_field,
        "arguments": arguments or {},
        "ui_fields": {
            "visible": visible,
            "defaults": {"site": "US", "page": 1, "limit": 20},
            "parameters": parameters or [],
        },
    }


SELLERSPRITE_TOOLS: Dict[str, Dict[str, Any]] = {
    "aba-research-monthly": _tool(
        "Amazon ABA 月度关键词机会", "按月发现热门、异动、增长和潜力关键词。", "选品与开发", "关键词/流量",
        "关键词 + 数据月份 + 研究模式 + Amazon 站点", "includeKeywords", profile="keyword", page=True, limit=True,
        arguments={"date": "$latest_month", "searchModel": 2},
        parameters=[
            {"name": "date", "label": "数据月份", "type": "text", "required": True, "default": "$latest_month", "help": "格式 yyyyMM，例如 202608"},
            {"name": "searchModel", "label": "研究模式", "type": "select", "required": True, "default": 2, "options": [1, 2, 3, 4, 5, 6], "help": "1 热门、2 异动、3 持续增长、4 快速飙升、5 潜力、6 长尾"},
        ],
    ),
    "aba-research-trend": _tool("Amazon ABA 关键词趋势", "查询关键词的 ABA 排名和搜索量趋势。", "数据分析", "趋势/监控", "关键词 + Amazon 站点", "keyword", profile="trend"),
    "aba-research-weekly": _tool(
        "Amazon ABA 周度关键词机会", "按关键词查询周度 ABA 排名、搜索量与竞争数据。", "选品与开发", "关键词/流量",
        "关键词 + 截止周六 + Amazon 站点", "includeKeywords", profile="keyword", page=True, limit=True,
        arguments={},
        parameters=[
            {"name": "date", "label": "截止周六", "type": "text", "required": False, "default": "", "help": "留空查询最新已发布周；也可填写 yyyyMMdd 格式的历史周六"},
        ],
    ),
    "asin-competitor": _tool("Amazon ASIN 竞品数据", "查询指定 ASIN 的相关竞品及核心运营数据。", "选品与开发", "商品/ASIN", "Amazon ASIN + 站点", "asin", limit=True),
    "asin-coupon-trend": _tool("Amazon ASIN 优惠价格", "查询商品原价、优惠类型、优惠金额和最终成交价。", "产品运营", "趋势/监控", "Amazon ASIN + 站点", "asin", profile="trend"),
    "asin-detail": _tool("Amazon ASIN 商品详情", "查询商品、类目、价格、评分、卖家、变体和 Listing 质量信息。", "选品与开发", "商品/ASIN", "Amazon ASIN + 站点", "asin"),
    "asin-detail-with-coupon-trend": _tool("Amazon ASIN 优惠券趋势", "查询完整商品详情及优惠券价格趋势。", "产品运营", "趋势/监控", "Amazon ASIN + 站点", "asin", profile="trend"),
    "asin-prediction": _tool("Amazon ASIN 销量预测", "查询近 14 个月销量并提供日/月销量、销售额、价格及 BSR 预测。", "数据分析", "趋势/监控", "Amazon ASIN + 站点", "asin", profile="trend"),
    "asin-sales-trend": _tool("Amazon ASIN 销售趋势", "查询父子体销量、销售额、历史价格和商品详情趋势。", "数据分析", "趋势/监控", "Amazon ASIN + 站点", "asin", profile="trend"),
    "bsr-prediction": _tool("Amazon BSR 销量预测", "根据一级类目和 BSR 预测日销量及近 30 天销量。", "数据分析", "趋势/监控", "BSR 排名 + 一级类目节点 + Amazon 站点", "bsr", profile="trend", parameters=[{"name": "categoryId", "label": "一级类目节点", "type": "text", "required": True, "default": "2619525011"}]),
    "competitor-lookup": _tool("Amazon 竞品列表查询", "按 ASIN、关键词、类目、品牌或卖家查询竞品运营数据。", "选品与开发", "商品/ASIN", "Amazon ASIN 或关键词 + 站点", "keyword", page=True, limit=True),
    "google-trend": _tool("Google Trends 趋势", "查询指定关键词在目标市场的 Google 搜索热度变化。", "数据分析", "趋势/监控", "关键词 + Amazon 站点", "keyword", profile="trend"),
    "keepa-info": _tool("Amazon 商品历史画像", "查询价格、BSR、评论、卖家数量和 Buy Box 等历史趋势。", "数据分析", "趋势/监控", "Amazon ASIN + 站点", "asin", profile="trend"),
    "keyword-conversion": _tool("Amazon 关键词转化率", "识别高转化搜索词并分析点击、搜索和购买转化。", "营销广告", "关键词/流量", "关键词 + 时间范围 + Amazon 站点", "keyword", profile="keyword", page=True, limit=True, arguments={"timeType": "WEEK"}, parameters=[{"name": "timeType", "label": "时间范围", "type": "select", "required": True, "default": "WEEK", "options": ["WEEK", "90D"]}]),
    "keyword-miner": _tool("Amazon 高级关键词挖掘", "综合需求、竞争、转化、PPC 和垄断程度筛选关键词。", "营销广告", "关键词/流量", "关键词 + Amazon 站点", "keyword", profile="keyword", page=True, limit=True),
    "keyword-order": _tool("Amazon ASIN 转化词反查", "反查一个或多个 ASIN 的曝光、流量和转化关键词。", "营销广告", "关键词/流量", "一个或多个 Amazon ASIN + 站点", "asins", profile="keyword", page=True, limit=True, arguments={"reverseType": "M", "date": "$latest_month"}, parameters=[{"name": "reverseType", "label": "回溯周期", "type": "select", "required": True, "default": "M", "options": ["M", "W"]}, {"name": "date", "label": "回溯日期", "type": "text", "required": True, "default": "$latest_month"}]),
    "keyword-research": _tool("Amazon 关键词市场研究", "从需求、竞争、转化、成本和成熟度评估关键词市场。", "选品与开发", "关键词/流量", "关键词 + Amazon 站点", "keywords", profile="keyword", page=True, limit=True),
    "keyword-research-trends": _tool("Amazon 关键词选品趋势", "查询搜索量、购买量、购买率及同比环比趋势。", "数据分析", "趋势/监控", "关键词 + Amazon 站点", "keyword", profile="trend"),
    "market-brand-concentration": _tool("Amazon 类目品牌集中度", "分析目标类目头部品牌的销量和销售额集中度。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-ebc-distribution": _tool("Amazon 类目 A+ 与视频分布", "分析 A+ 页面和视频配置对类目销量结构的影响。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-listing-date-distribution": _tool("Amazon 类目上架周期分布", "分析商品上架周期、销量贡献和新品接受度。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-listing-trend-distribution": _tool("Amazon 类目上架时间趋势", "分析绝对上架时间、销量贡献和生命周期结构。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-price-distribution": _tool("Amazon 类目价格分布", "分析价格区间、商品数量、销量占比和定价机会。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-product-concentration": _tool("Amazon 类目商品集中度", "分析头部 Listing 的销量、销售额和商品垄断程度。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-product-demand-trend": _tool("Amazon 类目需求趋势", "分析页面浏览量、商品数、退货率和搜索购买比。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="trend"),
    "market-rating-distribution": _tool("Amazon 类目评分值分布", "分析不同评分区间的商品数量、销量和市场成熟度。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-ratings-count-distribution": _tool("Amazon 类目评分数分布", "分析评分数区间、销量贡献和新品进入门槛。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-research": _tool("Amazon 类目市场研究", "评估类目规模、竞争、利润和新品进入可行性。", "选品与开发", "类目/市场", "类目关键词 + Amazon 站点", "departmentKeyword", profile="market", page=True, limit=True),
    "market-research-statistics": _tool("Amazon 类目市场统计", "对明确类目节点分析规模、成熟度、竞争和新品机会。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-seller-concentration": _tool("Amazon 类目卖家集中度", "分析头部卖家的销量集中度和市场壁垒。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-seller-country-distribution": _tool("Amazon 类目卖家国家分布", "分析卖家所属国家或地区及其销量、销售额占比。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "market-seller-type-concentration": _tool("Amazon 类目配送类型分布", "分析 Amazon 自营、FBA 和 FBM 的商品及销量结构。", "数据分析", "类目/市场", "类目节点路径 + Amazon 站点", "nodeIdPath", profile="market"),
    "product-node": _tool("Amazon 产品类目查询", "按关键词或节点查询类目层级、节点路径和商品数量。", "选品与开发", "类目/市场", "类目关键词或节点 ID + Amazon 站点", "keyword", profile="market"),
    "product-research": _tool("Amazon 商品池筛选", "按关键词、类目、价格、销量、利润、评分和配送方式筛选商品。", "选品与开发", "商品/ASIN", "关键词或类目 + Amazon 站点", "keyword", page=True, limit=True),
    "review": _tool("Amazon 评论列表", "查询指定 ASIN 的评论标题、内容、评分、评论人和时间。", "产品运营", "评论/VOC", "Amazon ASIN + 站点", "asin", profile="voc", page=True, limit=True),
    "trademark-country-list": _tool("商标支持国家列表", "查询卖家精灵商标数据支持的国家和地区。", "通用/热点", "商标", "输入“国家列表”即可", "", profile="market", site=False),
    "trademark-detail": _tool("商标详情查询", "按国家和商标编号查询商标详细信息。", "通用/热点", "商标", "商标编号 + 国家代码", "brandId", profile="market", site=False, arguments={"office": "US"}, parameters=[{"name": "office", "label": "商标国家代码", "type": "text", "required": True, "default": "US"}]),
    "trademark-list": _tool("商标列表查询", "按品牌名、申请人、国家或分类查询商标列表。", "通用/热点", "商标", "品牌名或商标关键词", "text", profile="market", page=True, limit=True, site=False),
    "trademark-stats": _tool("商标统计查询", "按品牌名和国家统计商标注册情况。", "数据分析", "商标", "品牌名或商标关键词", "text", profile="market", site=False, arguments={"office": ["US"]}, parameters=[{"name": "office", "label": "商标国家代码", "type": "list", "required": True, "default": ["US"]}]),
    "traffic-extend": _tool("Amazon ASIN 关键词拓展", "根据 ASIN 批量拓展并筛选高价值关键词。", "营销广告", "关键词/流量", "一个或多个 Amazon ASIN + 站点", "asinList", profile="keyword", page=True, limit=True, arguments={"queryType": 2}, parameters=[{"name": "queryType", "label": "变体范围", "type": "select", "required": True, "default": 2, "options": [0, 1, 2]}]),
    "traffic-keyword": _tool("Amazon ASIN 流量关键词", "查询指定 ASIN 的自然、广告和推荐流量关键词明细。", "营销广告", "关键词/流量", "Amazon ASIN + 站点", "asin", profile="keyword", page=True, limit=True),
    "traffic-keyword-stat": _tool("Amazon ASIN 流量关键词统计", "统计自然、广告和 Amazon 推荐体系的流量词结构。", "数据分析", "关键词/流量", "Amazon ASIN + 站点", "asin", profile="keyword"),
    "traffic-listing": _tool("Amazon ASIN 关联流量商品", "查询目标 ASIN 的关联商品、竞品结构和核心运营指标。", "选品与开发", "商品/ASIN", "一个或多个 Amazon ASIN + 站点", "asinList", limit=True, arguments={"relations": []}),
    "traffic-listing-stat": _tool("Amazon ASIN 关联流量统计", "统计免费与付费流量及不同关联类型的数量分布。", "数据分析", "关键词/流量", "Amazon ASIN + 站点", "asin", profile="keyword"),
    "traffic-source": _tool("Amazon ASIN 流量来源分析", "分析 ASIN 或关键词的自然、推荐和广告流量来源结构。", "数据分析", "关键词/流量", "Amazon ASIN 或关键词 + 站点", "q", profile="keyword", page=True, limit=True),
}


def merge_sellersprite_catalog(catalog: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Return the audited catalog plus missing official SellerSprite MCP tools."""
    result = [dict(item) for item in catalog]
    existing = {
        item.get("operation"): item
        for item in result
        if item.get("kind") == "direct" and item.get("provider") == "SellerSprite"
    }
    next_id = 1
    for operation, metadata in SELLERSPRITE_TOOLS.items():
        item = existing.get(operation)
        if item is None:
            item = {
                "id": f"ss-mcp-{next_id:04d}",
                "slug": f"wenmai-sellersprite-{operation}",
                "kind": "direct",
                "provider": "SellerSprite",
                "providers": ["SellerSprite"],
                "operation": operation,
                "available": True,
                "pending_reason": "",
            }
            result.append(item)
            next_id += 1
        item.update({
            "title": item.get("title") or metadata["title"],
            "description": item.get("description") or metadata["description"],
            "primary_category": item.get("primary_category") or metadata["primary_category"],
            "secondary_categories": item.get("secondary_categories") or (["数据分析"] if metadata["primary_category"] != "数据分析" else []),
            "tags": item.get("tags") or ["SellerSprite", "Amazon", metadata["capability"]],
            "input": item.get("input") or metadata["input"],
            "output": item.get("output") or metadata["output"],
            "capability": item.get("capability") or metadata["capability"],
            "mcp_only": True,
            "mcp_input_field": metadata["input_field"],
            "mcp_defaults": metadata["arguments"],
            "sellersprite_ui_fields": metadata["ui_fields"],
            "sellersprite_report_profile": metadata["report_profile"],
        })
    return result


def sellersprite_metadata(operation: str) -> Dict[str, Any]:
    return SELLERSPRITE_TOOLS.get(operation, {})
