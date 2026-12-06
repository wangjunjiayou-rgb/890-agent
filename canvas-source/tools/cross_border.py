"""Cross-border skill catalog, provider adapters, runs, history and artifacts."""

from __future__ import annotations

import asyncio
import csv
import datetime as dt
import hashlib
import html
import json
import math
import os
import re
import statistics
import time
import urllib.parse
import uuid
from collections import deque
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

import httpx
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from .sellersprite_catalog import merge_sellersprite_catalog, sellersprite_metadata
from .keepa_evidence import product_rows as keepa_product_rows
from . import seller_brief_report


REPORT_IMAGE_HOST_SUFFIXES = (
    "media-amazon.com",
    "ssl-images-amazon.com",
    "alicdn.com",
)
REPORT_IMAGE_MAX_BYTES = 10 * 1024 * 1024


def report_image_url_allowed(value: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(str(value or ""))
        host = (parsed.hostname or "").lower().rstrip(".")
        return (
            parsed.scheme == "https"
            and bool(host)
            and not parsed.username
            and not parsed.password
            and parsed.port in (None, 443)
            and any(host == suffix or host.endswith(f".{suffix}") for suffix in REPORT_IMAGE_HOST_SUFFIXES)
        )
    except ValueError:
        return False


PROVIDERS: Dict[str, Dict[str, Any]] = {
    "sorftime": {
        "name": "Sorftime",
        "docs": "https://www.sorftime.com/zh-CN/mcp",
        "default_transport": "auto",
        "transports": ["auto", "mcp", "api"],
        "api_required": ["account_sk", "base_url"],
        "mcp_required": ["mcp_key"],
        "fields": [
            {"id": "transport", "label": "接入方式", "env": "CROSS_BORDER_SORFTIME_TRANSPORT", "secret": False, "type": "select", "default": "auto", "options": [{"value": "auto", "label": "自动（MCP 优先）"}, {"value": "mcp", "label": "仅 MCP"}, {"value": "api", "label": "仅 API"}], "group": "通用"},
            {"id": "mcp_url", "label": "MCP 地址", "env": "CROSS_BORDER_SORFTIME_MCP_URL", "secret": False, "default": "https://mcp.sorftime.com", "group": "MCP"},
            {"id": "mcp_key", "label": "MCP Account-SK", "env": "CROSS_BORDER_SORFTIME_MCP_KEY", "secret": True, "group": "MCP"},
            {"id": "account_sk", "label": "API Account-SK", "env": "CROSS_BORDER_SORFTIME_ACCOUNT_SK", "secret": True, "group": "API"},
            {"id": "base_url", "label": "企业 API Base URL", "env": "CROSS_BORDER_SORFTIME_BASE_URL", "secret": False, "group": "API"},
        ],
        "note": "自动模式优先使用官方 MCP；MCP 未覆盖时回退企业 API。",
    },
    "sellersprite": {
        "name": "SellerSprite",
        "display_name": "卖家精灵",
        "docs": "https://open.sellersprite.com/mcp/16",
        "default_transport": "auto",
        "transports": ["auto", "mcp", "api"],
        "api_required": ["secret_key"],
        "mcp_required": ["mcp_secret_key"],
        "fields": [
            {"id": "transport", "label": "接入方式", "env": "CROSS_BORDER_SELLERSPRITE_TRANSPORT", "secret": False, "type": "select", "default": "auto", "options": [{"value": "auto", "label": "自动（MCP 优先）"}, {"value": "mcp", "label": "仅 MCP"}, {"value": "api", "label": "仅 API"}], "group": "通用"},
            {"id": "mcp_url", "label": "MCP 地址", "env": "CROSS_BORDER_SELLERSPRITE_MCP_URL", "secret": False, "default": "https://mcp.sellersprite.com/mcp", "group": "MCP"},
            {"id": "mcp_secret_key", "label": "MCP Secret-Key", "env": "CROSS_BORDER_SELLERSPRITE_MCP_KEY", "secret": True, "group": "MCP"},
            {"id": "secret_key", "label": "API Secret-Key", "env": "CROSS_BORDER_SELLERSPRITE_SECRET_KEY", "secret": True, "group": "API"},
        ],
        "note": "MCP 与 API 使用独立套餐和密钥；自动模式优先使用 MCP。",
    },
    "onebound": {
        "name": "Onebound",
        "display_name": "Onebound 万邦",
        "docs": "https://open.onebound.cn/help/api/",
        "default_transport": "api",
        "transports": ["api"],
        "api_required": ["key", "secret"],
        "mcp_required": [],
        "fields": [
            {"id": "key", "label": "API Key", "env": "CROSS_BORDER_ONEBOUND_KEY", "secret": True, "group": "API"},
            {"id": "secret", "label": "API Secret", "env": "CROSS_BORDER_ONEBOUND_SECRET", "secret": True, "group": "API"},
        ],
        "note": "官方暂未提供 MCP，继续使用 Key 与 Secret API。",
    },
    "sif": {
        "name": "SIF",
        "docs": "https://mcp.sif.com/",
        "default_transport": "mcp",
        "transports": ["mcp"],
        "api_required": [],
        "mcp_required": ["api_key"],
        "fields": [
            {"id": "mcp_url", "label": "MCP 地址", "env": "CROSS_BORDER_SIF_MCP_URL", "secret": False, "default": "https://mcp.sif.com/mcp", "group": "MCP"},
            {"id": "api_key", "label": "MCP/API Key", "env": "CROSS_BORDER_SIF_KEY", "secret": True, "group": "MCP"},
        ],
        "note": "通过官方 Streamable HTTP MCP 端点调用。",
    },
    "keepa": {
        "name": "Keepa",
        "docs": "https://keepa.com/api-docs/mcp.html",
        "default_transport": "api",
        "transports": ["auto", "mcp", "api"],
        "api_required": ["api_key"],
        "mcp_required": ["api_key"],
        "fields": [
            {"id": "transport", "label": "接入方式", "env": "CROSS_BORDER_KEEPA_TRANSPORT", "secret": False, "type": "select", "default": "api", "options": [{"value": "api", "label": "API（推荐）"}, {"value": "auto", "label": "自动（MCP 优先）"}, {"value": "mcp", "label": "仅 MCP"}], "group": "通用"},
            {"id": "mcp_url", "label": "MCP 地址", "env": "CROSS_BORDER_KEEPA_MCP_URL", "secret": False, "default": "https://keepa.com/mcp", "group": "MCP"},
            {"id": "api_key", "label": "API Key", "env": "CROSS_BORDER_KEEPA_KEY", "secret": True, "group": "通用"},
        ],
        "note": "官方 API 与中转 MCP 使用各自服务商的密钥和额度。中转服务请选择「仅 MCP」。",
    },
}

ACTIVE_PROVIDER_IDS = ("sorftime", "sellersprite", "onebound", "sif", "keepa")
FILTER_ONLY_SEARCH_OPERATIONS = {
    ("sorftime", "ali1688-product-search"),
    ("sorftime", "shopee-product-search"),
}

PROVIDER_ALIASES = {spec["name"].lower(): key for key, spec in PROVIDERS.items()}
SELLERSPRITE_PATHS = {
    "competitor-lookup": "/v1/product/competitor-lookup",
    "market-research-statistics": "/v1/market/statistics",
    "market-research": "/v1/market/research",
    "review": "/v1/review/list",
    "product-research": "/v1/product/research",
    "traffic-listing": "/v1/traffic/listing",
    "traffic-keyword": "/v1/traffic/keyword",
    "traffic-keyword-stat": "/v1/traffic/keyword/stat",
    "traffic-source": "/v1/traffic/source",
    "asin-detail-with-coupon-trend": "/v1/asin/detail-with-coupon-trend",
    "google-trend": "/v1/google/trend",
}
WORKFLOW_OPERATIONS = {
    "wenmai-amazon-asin-keyword-library-pipeline": {
        "SellerSprite": "traffic-keyword",
        "SIF": "market-get-asin-keyword-signals",
        "Sorftime": "competitor-product-keywords",
    },
    "wenmai-amazon-asin-sorftime-seller-brief-html": {
        "Sorftime": "product-detail",
        "SellerSprite": "competitor-lookup",
        "Keepa": "get-keepa-product-history",
    },
    "wenmai-amazon-competitive-intelligence-monitor": {
        "SellerSprite": "competitor-lookup",
        "SIF": "ops-get-listing-traffic-overview",
        "Keepa": "get-keepa-product-history",
    },
    "wenmai-amazon-product-research-standard": {
        "Sorftime": "category-report",
        "SellerSprite": "asin-competitor",
        "SIF": "market-get-keyword-history",
        "Keepa": "get-keepa-product-history",
    },
}

MCP_PROTOCOL_VERSION = "2025-06-18"
MCP_RATE_LIMIT = 30
MCP_RATE_WINDOW_SECONDS = 60.0
MCP_OPERATION_ALIASES: Dict[str, Dict[str, str]] = {
    "keepa": {
        "keepa-product-search": "search_products",
        "keepa-product-finder": "product_finder",
        "get-keepa-product-history": "get_product",
    }
}
ALI1688_IMAGE_MATCH_SLUG = "wenmai-sorftime-ali1688-product-search-from-image"
ALI1688_DEFAULT_RESULT_LIMIT = 20
ALI1688_MAX_RESULT_LIMIT = 100
ALI1688_DEFAULT_SEARCH_PAGES = 30
ALI1688_MAX_SEARCH_PAGES = 100
ALI1688_IMAGE_WEIGHT = 0.7
ALI1688_NAME_WEIGHT = 0.3
ALI1688_HIGH_IMAGE_SCORE = 90.0
ALI1688_DETAIL_CONCURRENCY = 5

BUSINESS_CONTAINER_KEYS = (
    "structuredContent",
    "data",
    "items",
    "products",
    "results",
    "rows",
    "records",
    "list",
    "result",
    "content",
)
ENVELOPE_METADATA_KEYS = {
    "provider", "operation", "_transport", "mock", "code", "error_code",
    "message", "msg", "success", "status", "request_id", "requestId",
    "trace_id", "traceId", "total", "page", "page_size", "pageSize",
    "query", "input", "parameters", "doc", "documentation", "help",
    "metadata", "fromCache", "responseShape", "query_context",
}
PAGINATION_METADATA_KEYS = {
    "count", "totalCount", "total_count", "totalRecords", "total_records",
    "recordCount", "record_count", "pageCount", "page_count", "pages",
    "hasNext", "has_next", "nextPage", "next_page",
    "guestId", "size", "took", "url", "order", "terminal", "hasNextPage", "guestVisited",
}
TEXT_CONTENT_BLOCK_KEYS = {"type", "text", "annotations", "_meta"}
EMPTY_TEXT_MARKERS = (
    "暂无数据", "暂无相关数据", "未找到相关数据", "没有找到相关数据",
    "no data found", "no relevant data", "data unavailable", "no results found", "no data available",
)
INSTRUCTION_TEXT_MARKERS = (
    "请调用以下工具", "需要先调用", "please call the following tool",
    "call the following tools", "to analyze a single product, call",
)
PROVIDER_RESULT_GUIDANCE: Dict[str, Dict[str, str]] = {
    "Sorftime": {
        "impact": "Amazon 选品、竞品、趋势和 1688 货源数据",
        "action": "在 API 设置中检查 Sorftime MCP 套餐额度和该工具权限；若 1688 详情仍缺字段，可配置 Onebound 1688-item-get 作为补全接口。",
    },
    "SellerSprite": {
        "impact": "Amazon ASIN 详情、关键词、流量和市场数据",
        "action": "在 API 设置中检查卖家精灵 MCP 套餐、站点权限和工具授权，然后用同一 ASIN 重新验证。",
    },
    "SIF": {
        "impact": "关键词历史、Listing 流量和市场信号",
        "action": "在 API 设置中检查 SIF MCP Key 与对应工具权限，并确认套餐包含所需关键词或流量数据。",
    },
    "Keepa": {
        "impact": "价格、BSR、Offer 和历史趋势",
        "action": "在 API 设置中补充 Keepa API Key（或 MCP），并确认账户 Token 足够调用对应历史接口。",
    },
    "Onebound": {
        "impact": "1688 商品、SKU、阶梯价、库存、店铺和供应商详情",
        "action": "在 API 设置中补充 Onebound Key 与 Secret，并开通对应 1688 接口权限。",
    },
    "工作台 AI": {
        "impact": "图片核验、标题语义判断和报告摘要",
        "action": "检查工作台模型连接后重试；只要核心数据已验证，AI 增强失败不会被当成完整结果。",
    },
}


class MCPUnavailableError(RuntimeError):
    """MCP transport or exact tool is unavailable; auto mode may use API."""


class CrossBorderProviderUpdate(BaseModel):
    provider: str
    values: Dict[str, str] = Field(default_factory=dict)
    clear_fields: List[str] = Field(default_factory=list)


class CrossBorderRunRequest(BaseModel):
    skill_slug: str
    input: str
    parameters: Dict[str, Any] = Field(default_factory=dict)


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).astimezone().isoformat(timespec="seconds")


def safe_json(value: Any) -> Any:
    try:
        json.dumps(value)
        return value
    except TypeError:
        return str(value)


def detect_main_input(text: str) -> Dict[str, str]:
    value = (text or "").strip()
    asin = re.search(r"(?<![A-Z0-9])(B0[A-Z0-9]{8})(?![A-Z0-9])", value.upper())
    if asin:
        return {"type": "asin", "value": asin.group(1), "raw": value}
    offer_url = re.search(r"https?://[^\s<>]*1688\.com/(?:offer|detail)/?(\d{8,16})", value, re.I)
    if not offer_url:
        offer_url = re.search(r"https?://[^\s<>]*1688\.com/[^\s<>]*?/offer/(\d{8,16})", value, re.I)
    if offer_url:
        return {"type": "product_id", "value": offer_url.group(1), "raw": value}
    product_id = re.fullmatch(r"\s*(\d{8,16})\s*", value)
    if product_id:
        return {"type": "product_id", "value": product_id.group(1), "raw": value}
    url = re.search(r"https?://[^\s<>]+", value, re.I)
    if url:
        return {"type": "url", "value": url.group(0).rstrip("，。！？,.;:)]}"), "raw": value}
    return {"type": "keyword", "value": value, "raw": value}


def site_defaults(value: str) -> Dict[str, Any]:
    site = (value or "US").strip().upper()
    domains = {"US": 1, "GB": 2, "DE": 3, "FR": 4, "JP": 5, "CA": 6, "IT": 8, "ES": 9, "IN": 10, "MX": 11}
    marketplaces = {"US": "US", "GB": "UK", "DE": "DE", "FR": "FR", "JP": "JP", "CA": "CA", "IT": "IT", "ES": "ES", "IN": "IN", "MX": "MX"}
    return {"site": site, "domain": domains.get(site, 1), "marketplace": marketplaces.get(site, site)}


def _non_business_text(value: str) -> bool:
    lowered = re.sub(r"\s+", " ", value.strip().lower())
    if not lowered:
        return True
    if len(lowered) <= 200 and any(marker in lowered for marker in EMPTY_TEXT_MARKERS):
        return True
    return any(marker in lowered for marker in INSTRUCTION_TEXT_MARKERS)


def business_payload(value: Any, depth: int = 0) -> Any:
    """Remove transport envelopes so metadata cannot masquerade as business data."""
    if depth > 6:
        return value
    if isinstance(value, list):
        cleaned = [business_payload(child, depth + 1) for child in value]
        return [child for child in cleaned if child not in (None, "", [], {})]
    if not isinstance(value, dict):
        return value
    if (
        value.get("type") == "text"
        and isinstance(value.get("text"), str)
        and not (set(value) - TEXT_CONTENT_BLOCK_KEYS)
    ):
        text = value["text"].strip()
        return [] if _non_business_text(text) else text
    siblings = {
        key: child for key, child in value.items()
        if key not in ENVELOPE_METADATA_KEYS and key not in BUSINESS_CONTAINER_KEYS
    }
    found_container = False
    populated_containers: Dict[str, Any] = {}
    for key in BUSINESS_CONTAINER_KEYS:
        if key not in value:
            continue
        found_container = True
        child = value.get(key)
        if child not in (None, "", [], {}):
            populated_containers[key] = business_payload(child, depth + 1)
    if found_container:
        siblings = {key: child for key, child in siblings.items() if key not in PAGINATION_METADATA_KEYS}
    if siblings:
        return {**siblings, **populated_containers}
    if populated_containers:
        return next(iter(populated_containers.values()))
    if found_container:
        return []
    return siblings


def flatten_rows(value: Any, limit: int = 500) -> List[Dict[str, Any]]:
    value = business_payload(value)
    candidates: List[Any] = []
    if isinstance(value, list):
        candidates = value
    elif isinstance(value, dict):
        candidates = [value] if value else []

    def flatten_item(item: Any) -> Dict[str, Any]:
        flattened: Dict[str, Any] = {}

        def visit(current: Any, path: str) -> None:
            if current in (None, "", [], {}):
                return
            if isinstance(current, dict):
                for key, child in current.items():
                    child_path = f"{path}.{key}" if path else str(key)
                    visit(child, child_path)
                return
            if isinstance(current, list):
                for index, child in enumerate(current):
                    visit(child, f"{path}[{index}]" if path else f"[{index}]")
                return
            flattened[path or "value"] = safe_json(current)

        visit(item, "")
        return flattened

    rows: List[Dict[str, Any]] = []
    for item in candidates[:limit]:
        if isinstance(item, dict):
            row = flatten_item(item)
            if row:
                rows.append(row)
        else:
            rows.append({"value": safe_json(item)})
    return rows


class CrossBorderRuntime:
    def __init__(
        self,
        base_dir: Path,
        read_env: Callable[[str], str],
        update_env: Callable[[Dict[str, str]], None],
        mask_secret: Callable[[str], str],
        ai_summary: Optional[Callable[[str], Awaitable[str]]] = None,
        ai_vision: Optional[Callable[..., Awaitable[str]]] = None,
    ) -> None:
        self.base_dir = base_dir
        self.catalog_path = base_dir / "tools" / "cross_border_data" / "cross_border_skills.json"
        self.runtime_specs_path = base_dir / "tools" / "cross_border_data" / "cross_border_skill_specs.json"
        self.sellersprite_verification_path = base_dir / "tools" / "cross_border_data" / "sellersprite_verified_tools.json"
        self.runs_dir = base_dir / "data" / "cross_border" / "runs"
        from tools.media_storage import get_media_storage
        self.media_storage = get_media_storage(base_dir)
        self.runs_dir.mkdir(parents=True, exist_ok=True)
        self.read_env = read_env
        self.update_env = update_env
        self.mask_secret = mask_secret
        self.ai_summary = ai_summary
        self.ai_vision = ai_vision
        self.match_profiles_dir = base_dir / "data" / "cross_border" / "match_profiles"
        self.tasks: Dict[str, asyncio.Task[Any]] = {}
        self.cancelled: set[str] = set()
        self.mcp_tools: Dict[str, set[str]] = {}
        self.mcp_tool_schemas: Dict[str, Dict[str, Dict[str, Any]]] = {}
        self.mcp_errors: Dict[str, str] = {}
        self.mcp_checked_at: Dict[str, str] = {}
        self.mcp_discovery_tasks: Dict[str, asyncio.Task[Any]] = {}
        self.mcp_call_times: Dict[str, deque[float]] = {provider_id: deque() for provider_id in PROVIDERS}
        self.mcp_rate_locks: Dict[str, asyncio.Lock] = {provider_id: asyncio.Lock() for provider_id in PROVIDERS}
        self.catalog = merge_sellersprite_catalog(json.loads(self.catalog_path.read_text(encoding="utf-8-sig")))
        self.by_slug = {item["slug"]: item for item in self.catalog}
        self.sellersprite_verified = self._load_sellersprite_verification()
        specs_payload = json.loads(self.runtime_specs_path.read_text(encoding="utf-8-sig")) if self.runtime_specs_path.exists() else {"version": "legacy", "skills": []}
        self.runtime_specs_version = specs_payload.get("version", "legacy")
        self.runtime_specs = {item["slug"]: item for item in specs_payload.get("skills", [])}
        self.operation_contracts: Dict[tuple[str, str], Dict[str, Any]] = {}
        for runtime_spec in self.runtime_specs.values():
            package = runtime_spec.get("package", {})
            catalog_skill = self.by_slug.get(runtime_spec.get("slug", ""), {})
            provider_id = PROVIDER_ALIASES.get(str(catalog_skill.get("provider", "")).lower())
            operation = str(catalog_skill.get("operation") or "")
            if package.get("request_fields") and provider_id and operation:
                self.operation_contracts[(provider_id, operation)] = package
        self.delivery_verified_slugs = self._load_delivery_verified_slugs()

    @staticmethod
    def _default_result_contract(skill: Dict[str, Any]) -> Dict[str, Any]:
        if skill.get("slug") == ALI1688_IMAGE_MATCH_SLUG:
            return {
                "min_rows": 1,
                "min_evidence": 1,
                "allow_empty": False,
                "required_any_fields": [
                    ["product_id"],
                    ["title"],
                    ["photo", "image_url"],
                    ["url"],
                    ["similarity", "visual_match_score"],
                ],
            }
        return {
            "min_rows": 1,
            "min_evidence": 1,
            "allow_empty": False,
            "required_any_fields": [],
        }

    def skill_spec(self, skill: Dict[str, Any]) -> Dict[str, Any]:
        spec = self.runtime_specs.get(skill["slug"])
        if skill.get("kind") == "direct" and skill.get("provider") == "SellerSprite":
            metadata = sellersprite_metadata(skill.get("operation", ""))
            base = dict(spec or {})
            return {
                **base,
                "slug": skill["slug"],
                "title": skill["title"],
                "execution_mode": "direct",
                "report_profile": metadata.get("report_profile", skill.get("sellersprite_report_profile", "product")),
                "input_contract": skill.get("input", ""),
                "output_contract": skill.get("output", ""),
                "ui_fields": skill.get("sellersprite_ui_fields", {"visible": ["site", "note"], "defaults": {"site": "US", "page": 1, "limit": 20}, "parameters": []}),
                "primary_calls": [{
                    "id": "primary",
                    "provider": "sellersprite",
                    "operation": skill["operation"],
                    "required": True,
                    "arguments": dict(skill.get("mcp_defaults") or {}),
                }],
                "supplemental_calls": [],
                "expected_sections": base.get("expected_sections") or ["核心结论", "结构化结果", "数据来源与限制"],
                "artifacts": base.get("artifacts") or ["html", "markdown", "json", "csv"],
                "degrade_on_supplement_failure": False,
                "result_contract": base.get("result_contract") or self._default_result_contract(skill),
            }
        if spec:
            return {**spec, "result_contract": spec.get("result_contract") or self._default_result_contract(skill)}
        operations = self.skill_operations(skill)
        calls = [
            {"id": f"{provider}_{operation}".replace("-", "_"), "provider": PROVIDER_ALIASES[provider.lower()], "operation": operation, "required": True}
            for provider, operation in operations.items()
        ]
        return {
            "slug": skill["slug"],
            "title": skill["title"],
            "execution_mode": skill.get("kind", "direct"),
            "report_profile": "workflow" if skill.get("kind") == "workflow" else "product",
            "input_contract": skill.get("input", ""),
            "output_contract": skill.get("output", ""),
            "ui_fields": {"visible": ["note"], "defaults": {"site": "US", "page": 1, "limit": 20}},
            "primary_calls": calls,
            "supplemental_calls": [],
            "expected_sections": ["核心结论", "结构化结果", "数据来源与限制"],
            "artifacts": ["html", "markdown", "json", "csv"] + (["xlsx"] if skill.get("kind") == "workflow" else []),
            "degrade_on_supplement_failure": True,
            "result_contract": self._default_result_contract(skill),
        }

    def planned_calls(self, skill: Dict[str, Any], input_type: str = "") -> List[Dict[str, Any]]:
        spec = self.skill_spec(skill)
        calls = [dict(item) for item in [*spec.get("primary_calls", []), *spec.get("supplemental_calls", [])]]
        if input_type:
            calls = [item for item in calls if not item.get("when_input") or item["when_input"] == input_type]
        if input_type == "asin":
            for item in calls:
                if item["provider"] == "sellersprite" and item["operation"] == "competitor-lookup":
                    item["operation"] = "asin-competitor"
        return calls

    def validate_skill_input(self, skill: Dict[str, Any], main_input: Dict[str, str], parameters: Optional[Dict[str, Any]] = None) -> None:
        calls = self.planned_calls(skill)
        asin_only = skill.get("slug") in {"wenmai-amazon-competitive-intelligence-monitor", "wenmai-keepa-product-detail", "wenmai-keepa-product-history"}
        if (asin_only or (calls and all(item.get("when_input") == "asin" for item in calls))) and main_input.get("type") != "asin":
            raise HTTPException(400, "请输入有效的 Amazon ASIN 或包含 ASIN 的商品链接，例如 B0DM4HZ9J1；注意 B0 中是数字 0，不是字母 O")
        if skill.get("slug") == "wenmai-amazon-product-research-standard" and not re.fullmatch(r"\d+", main_input.get("value", "")):
            raise HTTPException(400, "该报告需要 Amazon 类目节点 ID；关键词筛选请使用 Amazon 商品筛选技能")
        if skill.get("slug") == seller_brief_report.SLUG:
            for key in ("purchase_cost", "freight_cost", "advertising_cost", "returns_cost"):
                value = (parameters or {}).get(key)
                if value not in (None, "") and seller_brief_report.num(value) is None:
                    raise HTTPException(400, "单件成本必须为大于或等于零的有效本币金额；留空才使用情景假设")
        if skill.get("kind") != "direct":
            return
        parameters = parameters or {}
        if skill.get("slug") == ALI1688_IMAGE_MATCH_SLUG:
            input_type = main_input.get("type")
            if input_type not in {"asin", "product_id", "url"}:
                raise HTTPException(400, "请输入 Amazon ASIN、1688 商品 ID、商品链接或公开图片 URL")
            if input_type == "url" and not str(parameters.get("product_name") or "").strip():
                raise HTTPException(400, "直接使用图片 URL 时必须填写商品名称，系统会用图片和名称双重核验")
            try:
                limit_value = float(parameters.get("limit", ALI1688_DEFAULT_RESULT_LIMIT))
                limit = int(limit_value)
            except (TypeError, ValueError):
                limit = 0
                limit_value = 0.0
            if not limit_value.is_integer() or not 1 <= limit <= ALI1688_MAX_RESULT_LIMIT:
                raise HTTPException(400, f"生成结果数量必须是 1 到 {ALI1688_MAX_RESULT_LIMIT} 的整数")
            try:
                search_pages_value = float(parameters.get("search_pages", ALI1688_DEFAULT_SEARCH_PAGES))
                search_pages = int(search_pages_value)
            except (TypeError, ValueError):
                search_pages = 0
                search_pages_value = 0.0
            if not search_pages_value.is_integer() or not 1 <= search_pages <= ALI1688_MAX_SEARCH_PAGES:
                raise HTTPException(400, f"检索范围页数必须是 1 到 {ALI1688_MAX_SEARCH_PAGES} 的整数")
            if parameters.get("exclude_low_price", "否") not in ("否", "是"):
                raise HTTPException(400, "是否剔除引流款请选择是或否")
            if parameters.get("exclude_low_price") == "是" and parameters.get("minimum_price") not in (None, ""):
                try:
                    minimum_price = float(parameters["minimum_price"])
                except (TypeError, ValueError):
                    minimum_price = -1
                if isinstance(parameters["minimum_price"], bool) or not math.isfinite(minimum_price) or minimum_price < 0:
                    raise HTTPException(400, "最低价必须是大于或等于 0 的有效金额，或留空")
            return
        required_fields = {
            str(field.get("name", ""))
            for planned in self.planned_calls(skill)
            for field in self.operation_contracts.get((planned["provider"], planned["operation"]), {}).get("request_fields", [])
            if field.get("required")
        }
        if "image_url" in required_fields and main_input.get("type") != "url":
            if main_input.get("type") == "asin":
                detail = "当前输入是 Amazon ASIN；请改为图片 URL，或选择“Amazon ASIN 商品详情”"
            else:
                detail = "当前输入不是图片 URL"
            raise HTTPException(400, f"{skill['title']}需要公开可访问的商品图片 URL，{detail}")

    def normalize_call_params(self, planned: Dict[str, Any], params: Dict[str, Any]) -> Dict[str, Any]:
        if planned.get("provider") == "sellersprite":
            return params
        if planned.get("provider") == "keepa" and urllib.parse.urlparse(self.provider_config("keepa").get("mcp_url", "")).hostname == "mcp.keepamore.com":
            return params
        contract = self.operation_contracts.get((planned["provider"], planned["operation"]), {})
        fields = contract.get("request_fields") or []
        if not fields:
            return params
        detected = detect_main_input(str(params.get("raw") or params.get("value") or params.get("asin") or params.get("keyword") or ""))
        value = detected.get("value", "")
        site = str(params.get("site") or "US").upper()
        filter_only_search = (planned["provider"], planned["operation"]) in FILTER_ONLY_SEARCH_OPERATIONS
        aliases: Dict[str, Any] = {
            "asin": value if detected["type"] == "asin" else params.get("asin", ""),
            "keyword": value,
            "keywords": value,
            "query": value,
            "q": value,
            "search": value,
            "search_term": value,
            "search_name": value,
            "product_name": value,
            "name": value,
            "url": value if detected["type"] == "url" else params.get("url", ""),
            "product_id": params.get("product_id") if filter_only_search else value,
            "item_id": value,
            "shop_id": value,
            "node_id": params.get("node_id") if filter_only_search else value,
            "amz_site": site,
            "site": site,
            "country": site,
            "keyword_support_site": site,
            "marketplace": params.get("marketplace") or site,
            "domain": params.get("domain"),
            "date": value,
            "search_time": value,
            "page": params.get("page"),
            "page_size": params.get("limit"),
            "limit": params.get("limit"),
            "size": params.get("limit"),
        }
        sample = contract.get("request_sample") if isinstance(contract.get("request_sample"), dict) else {}
        normalized: Dict[str, Any] = {}
        for field in fields:
            name = field["name"]
            candidate = params.get(name)
            if candidate in (None, "", []):
                candidate = aliases.get(name.lower())
            if candidate in (None, "", []) and field.get("required") and name in sample:
                candidate = sample[name]
            if planned["provider"] == "sorftime" and planned["operation"] == "product-search-from-history" and name == "search_time":
                candidate = self._normalize_year_month(candidate)
            if candidate not in (None, "", []):
                normalized[name] = candidate
        return normalized or params

    def provider_config(self, provider_id: str) -> Dict[str, str]:
        spec = PROVIDERS[provider_id]
        return {
            field["id"]: ((self.read_env(field["env"]) or "").strip() or str(field.get("default", "")))
            for field in spec["fields"]
        }

    def provider_transport(self, provider_id: str) -> str:
        spec = PROVIDERS[provider_id]
        mode = self.provider_config(provider_id).get("transport") or spec["default_transport"]
        return mode if mode in spec["transports"] else spec["default_transport"]

    def api_configured(self, provider_id: str) -> bool:
        required = PROVIDERS[provider_id].get("api_required", [])
        config = self.provider_config(provider_id)
        return bool(required) and all(config.get(field_id) for field_id in required)

    def mcp_configured(self, provider_id: str) -> bool:
        required = PROVIDERS[provider_id].get("mcp_required", [])
        config = self.provider_config(provider_id)
        return bool(required) and all(config.get(field_id) for field_id in required)

    def provider_ready(self, provider_id: str) -> bool:
        mode = self.provider_transport(provider_id)
        if mode == "api":
            return self.api_configured(provider_id)
        if mode == "mcp":
            return self.mcp_configured(provider_id)
        return self.mcp_configured(provider_id) or self.api_configured(provider_id)

    def expected_mcp_tool(self, provider_id: str, operation: str) -> str:
        if provider_id == "keepa" and urllib.parse.urlparse(self.provider_config(provider_id).get("mcp_url", "")).hostname == "mcp.keepamore.com":
            return {
                "keepa-product-search": "keepa_product_search",
                "keepa-product-finder": "keepa_get_product",
                "get-keepa-product-history": "keepa_get_product",
            }.get(operation, operation.replace("-", "_"))
        return MCP_OPERATION_ALIASES.get(provider_id, {}).get(operation, operation.replace("-", "_"))

    def mcp_arguments(self, provider_id: str, operation: str, params: Dict[str, Any]) -> Dict[str, Any]:
        if provider_id == "sorftime" and operation == "product-trend":
            detected = detect_main_input(str(params.get("raw") or params.get("value") or ""))
            asin = str(params.get("asin") or (detected.get("value") if detected.get("type") == "asin" else "")).strip().upper()
            if not asin:
                raise ValueError("请输入有效的 Amazon ASIN，例如 B0FPJ6RYFN")
            arguments = {
                "asin": asin,
                "amz_site": str(params.get("site") or params.get("marketplace") or "US").strip().upper(),
            }
            trend_type = str(params.get("product_trend_type") or "").strip()
            if trend_type:
                arguments["product_trend_type"] = trend_type
            return arguments
        tool_name = self.expected_mcp_tool(provider_id, operation)
        if provider_id == "keepa" and tool_name in {"keepa_get_product", "keepa_product_search"}:
            params = dict(params)
            params["country"] = str(params.get("country") or params.get("site") or params.get("marketplace") or "US").lower()
            params["country"] = {"gb": "uk"}.get(params["country"], params["country"])
            params.setdefault("stats", "180" if tool_name == "keepa_product_search" else 180)
            if tool_name == "keepa_get_product":
                params.setdefault("history", operation == "get-keepa-product-history")
                if params["history"]:
                    params.setdefault("days", 180)
                    params.setdefault("detailLevel", "full")
                    params.setdefault("rating", True)
                    params.setdefault("buybox", True)
        schema = self.mcp_tool_schemas.get(provider_id, {}).get(tool_name, {})
        properties = schema.get("properties") if isinstance(schema, dict) else None
        if not isinstance(properties, dict):
            return params
        if not properties:
            return {}
        detected = detect_main_input(str(params.get("raw") or params.get("value") or params.get("asin") or params.get("keyword") or params.get("url") or params.get("product_id") or ""))
        value = detected.get("value", "")
        site = str(params.get("site") or "US").upper()
        filter_only_search = (provider_id, operation) in FILTER_ONLY_SEARCH_OPERATIONS
        aliases: Dict[str, Any] = {
            "asin": value if detected["type"] == "asin" else "",
            "asins": [value] if detected["type"] == "asin" else [],
            "keyword": value,
            "keywords": [value] if value else [],
            "query": value,
            "term": value,
            "search_term": value,
            "search_name": value,
            "product_name": value,
            "name": value,
            "url": value if detected["type"] == "url" else "",
            "product_id": params.get("product_id") if filter_only_search else value,
            "item_id": value,
            "shop_id": value,
            "node_id": params.get("node_id") if filter_only_search else value,
            "marketplace": params.get("marketplace") or site,
            "market": params.get("marketplace") or site,
            "amz_site": site,
            "site": site,
            "country": site,
            "keyword_support_site": site,
            "domain": params.get("domain"),
            "date": value,
            "search_time": value,
            "page": params.get("page"),
            "page_size": params.get("limit"),
            "size": params.get("limit"),
            "limit": params.get("limit"),
            "count": params.get("limit"),
        }
        metadata = sellersprite_metadata(operation) if provider_id == "sellersprite" else {}
        input_field = str(metadata.get("input_field") or "")
        if input_field:
            aliases[input_field.lower()] = value
        if detected["type"] == "asin":
            aliases.update({"asins": [value], "asinlist": [value], "q": value})
        aliases.update({str(key).lower(): self._resolve_dynamic_value(candidate) for key, candidate in (metadata.get("arguments") or {}).items()})
        for key, candidate in params.items():
            aliases[str(key).lower()] = self._resolve_dynamic_value(candidate)
        if provider_id == "sorftime" and operation == "product-search-from-history":
            params = {**params, "search_time": self._normalize_year_month(params.get("search_time"))}
            aliases["search_time"] = self._normalize_year_month(aliases.get("search_time"))
        arguments = self._schema_arguments(schema, params, aliases)
        if provider_id == "sellersprite" and operation == "aba-research-weekly":
            # The weekly keyword endpoint rejects searchModel with includeKeywords.
            arguments.get("request", arguments).pop("searchModel", None)
            if not params.get("date"):
                arguments.get("request", arguments).pop("date", None)
        return arguments

    @staticmethod
    def _normalize_year_month(value: Any) -> Any:
        text = str(value or "").strip()
        return f"{text[:4]}-{text[4:]}" if re.fullmatch(r"\d{6}", text) else value

    @staticmethod
    def _resolve_dynamic_value(value: Any) -> Any:
        if value == "$latest_month":
            today = dt.date.today().replace(day=1)
            return (today - dt.timedelta(days=1)).strftime("%Y%m")
        if value == "$latest_month_dash":
            today = dt.date.today().replace(day=1)
            return (today - dt.timedelta(days=1)).strftime("%Y-%m")
        if value == "$last_saturday":
            today = dt.date.today()
            days_since_saturday = (today.weekday() - 5) % 7 or 7
            return (today - dt.timedelta(days=days_since_saturday)).strftime("%Y%m%d")
        return value

    @classmethod
    def _coerce_schema_value(cls, value: Any, field_schema: Dict[str, Any]) -> Any:
        value = cls._resolve_dynamic_value(value)
        field_type = field_schema.get("type")
        if field_type == "array":
            if isinstance(value, list):
                return value
            if isinstance(value, str):
                return [item.strip() for item in re.split(r"[,，\s]+", value) if item.strip()]
            return [value]
        if field_type == "integer" and not isinstance(value, bool):
            try:
                return int(value)
            except (TypeError, ValueError):
                return value
        if field_type == "number" and not isinstance(value, bool):
            try:
                return float(value)
            except (TypeError, ValueError):
                return value
        if field_type == "boolean" and isinstance(value, str):
            return value.strip().lower() in {"1", "true", "yes", "y", "是"}
        return value

    @classmethod
    def _schema_arguments(cls, schema: Dict[str, Any], params: Dict[str, Any], aliases: Dict[str, Any]) -> Dict[str, Any]:
        properties = schema.get("properties") if isinstance(schema, dict) else None
        if not isinstance(properties, dict):
            return {}
        required = set(schema.get("required") or [])
        result: Dict[str, Any] = {}
        for name, field_schema in properties.items():
            field_schema = field_schema if isinstance(field_schema, dict) else {}
            low_name = str(name).lower()
            has_candidate = name in params or low_name in aliases
            candidate = params.get(name)
            if candidate in (None, "", []) and low_name in aliases:
                candidate = aliases.get(low_name)
            if field_schema.get("type") == "object":
                nested_params = candidate if isinstance(candidate, dict) else params
                nested = cls._schema_arguments(field_schema, nested_params, aliases)
                if nested or name in required:
                    result[name] = nested
                continue
            if candidate not in (None, "", []) or (name in required and has_candidate and candidate == []):
                result[name] = cls._coerce_schema_value(candidate, field_schema)
        return result

    def _load_sellersprite_verification(self) -> Dict[str, Dict[str, Any]]:
        if not self.sellersprite_verification_path.exists():
            return {}
        try:
            payload = json.loads(self.sellersprite_verification_path.read_text(encoding="utf-8-sig"))
        except (OSError, json.JSONDecodeError):
            return {}
        result: Dict[str, Dict[str, Any]] = {}
        for entry in payload.get("tools", []):
            if isinstance(entry, str):
                result[entry] = {"operation": entry, "status": "passed"}
            elif isinstance(entry, dict) and entry.get("operation") and entry.get("status") == "passed":
                result[str(entry["operation"])] = entry
        return result

    @staticmethod
    def _record_delivery_passed(record: Dict[str, Any]) -> bool:
        sources = [item for item in record.get("sources", []) if isinstance(item, dict)]
        if any(item.get("transport") == "mock" for item in sources):
            return False
        required_call_ids = {
            str(item.get("id")) for item in record.get("call_plan", [])
            if isinstance(item, dict) and item.get("required") and item.get("id")
        }
        source_status_by_call = {
            str(item.get("call_id")): item.get("status")
            for item in sources if item.get("call_id")
        }

        def required_source_ok(call_id: str) -> bool:
            if source_status_by_call.get(call_id) == "ok":
                return True
            if record.get("skill_slug") == ALI1688_IMAGE_MATCH_SLUG and call_id == "primary":
                return all(any(source_id.startswith(prefix) and status == "ok" for source_id, status in source_status_by_call.items()) for prefix in ("image_search_p", "name_search_p"))
            if record.get("skill_slug") == ALI1688_IMAGE_MATCH_SLUG and call_id in {"image_search", "name_search"}:
                prefix = f"{call_id}_p"
                return any(source_id.startswith(prefix) and status == "ok" for source_id, status in source_status_by_call.items())
            return False

        if required_call_ids and any(not required_source_ok(call_id) for call_id in required_call_ids):
            return False
        if any(item.get("required") and item.get("status") != "ok" for item in sources):
            return False
        gate = record.get("delivery_gate")
        if isinstance(gate, dict):
            return record.get("status") == "completed" and bool(gate.get("passed")) and gate.get("verification_mode", "live") != "mock"
        if record.get("status") != "completed" or not record.get("evidence"):
            return False
        normalized = record.get("normalized_data") or {}
        if record.get("skill_slug") == ALI1688_IMAGE_MATCH_SLUG:
            candidates = normalized.get("candidates") if isinstance(normalized, dict) else None
            if not isinstance(candidates, list):
                return False

            def populated(row: Dict[str, Any], *fields: str) -> bool:
                return any(row.get(field) not in (None, "", [], {}) for field in fields)

            return any(
                isinstance(row, dict)
                and row.get("verification_status") == "verified"
                and populated(row, "product_id")
                and populated(row, "title")
                and populated(row, "photo", "image_url")
                and populated(row, "url")
                and populated(row, "similarity", "visual_match_score")
                for row in candidates
            )
        rows = normalized.get("rows") if isinstance(normalized, dict) else None
        if not isinstance(rows, list):
            return False
        metadata = {"call_id", "source", "operation", "provider", "_transport", "data", "items", "result", "content"}
        def populated_row(row: Dict[str, Any]) -> bool:
            return any(
                key not in metadata and CrossBorderRuntime._has_business_value(value)
                for key, value in row.items()
            )

        if not required_call_ids:
            return any(isinstance(row, dict) and populated_row(row) for row in rows)
        valid_call_ids = {
            str(row.get("call_id")) for row in rows
            if isinstance(row, dict) and populated_row(row)
        }
        return required_call_ids.issubset(valid_call_ids)

    def _load_delivery_verified_slugs(self) -> set[str]:
        latest: Dict[str, Dict[str, Any]] = {}
        for path in self.runs_dir.glob("*/run.json"):
            try:
                record = json.loads(path.read_text(encoding="utf-8-sig"))
            except (OSError, json.JSONDecodeError):
                continue
            slug = str(record.get("skill_slug") or "")
            if slug not in self.by_slug or record.get("status") not in {"completed", "failed"} or any(source.get("transport") == "mock" for source in record.get("sources", [])):
                continue
            if record.get("created_at", "") >= latest.get(slug, {}).get("created_at", ""):
                latest[slug] = record
        self.delivery_latest_quality = {slug: record.get("quality_status", "") for slug, record in latest.items()}
        return {slug for slug, record in latest.items() if self._record_delivery_passed(record)}

    @staticmethod
    def _schema_sha256(schema: Dict[str, Any]) -> str:
        encoded = json.dumps(schema, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        return hashlib.sha256(encoded).hexdigest()

    def skill_verified_runnable(self, skill: Dict[str, Any]) -> bool:
        if skill.get("slug") not in self.delivery_verified_slugs:
            return False
        return all(
            self.resolve_transport(item["provider"], item["operation"])
            for item in self.planned_calls(skill)
            if item.get("required")
        )

    def mcp_covers(self, provider_id: str, operation: str) -> Optional[bool]:
        if provider_id not in self.mcp_tools:
            return None
        return self.expected_mcp_tool(provider_id, operation) in self.mcp_tools[provider_id]

    def resolve_transport(self, provider_id: str, operation: str) -> Optional[str]:
        mode = self.provider_transport(provider_id)
        api_ready = self.api_configured(provider_id)
        mcp_ready = self.mcp_configured(provider_id)
        coverage = self.mcp_covers(provider_id, operation)
        if mode == "api":
            return "api" if api_ready else None
        if mode == "mcp":
            return "mcp" if mcp_ready and coverage is not False and provider_id not in self.mcp_errors else None
        if mcp_ready and coverage is not False and provider_id not in self.mcp_errors:
            return "mcp"
        return "api" if api_ready else None

    def operation_status(self, provider_id: str, operation: str) -> Dict[str, Any]:
        transport = self.resolve_transport(provider_id, operation)
        return {
            "provider": provider_id,
            "operation": operation,
            "transport": transport or "",
            "configured": bool(transport),
            "mcp_tool": self.expected_mcp_tool(provider_id, operation),
            "mcp_coverage": self.mcp_covers(provider_id, operation),
            "error": self.mcp_errors.get(provider_id, ""),
        }

    def provider_operations(self, provider_id: str) -> List[str]:
        operations = set()
        for skill in self.catalog:
            if not skill.get("available"):
                continue
            for provider_name, operation in self.skill_operations(skill).items():
                if PROVIDER_ALIASES[provider_name.lower()] == provider_id:
                    operations.add(operation)
        return sorted(operations)

    def public_provider(self, provider_id: str) -> Dict[str, Any]:
        spec = PROVIDERS[provider_id]
        config = self.provider_config(provider_id)
        mode = self.provider_transport(provider_id)
        if mode == "api":
            active_transport = "api" if self.api_configured(provider_id) else ""
        elif mode == "mcp":
            active_transport = "mcp" if self.mcp_configured(provider_id) else ""
        elif self.mcp_configured(provider_id) and provider_id not in self.mcp_errors:
            active_transport = "mcp"
        else:
            active_transport = "api" if self.api_configured(provider_id) else ("mcp" if self.mcp_configured(provider_id) else "")
        fields = []
        for field in spec["fields"]:
            value = config.get(field["id"], "")
            fields.append(
                {
                    "id": field["id"],
                    "label": field["label"],
                    "secret": field["secret"],
                    "type": field.get("type", "text"),
                    "options": field.get("options", []),
                    "group": field.get("group", "通用"),
                    "env": field["env"],
                    "configured": bool(value),
                    "masked": self.mask_secret(value) if value and field["secret"] else "",
                    "value": value if value and not field["secret"] else "",
                }
            )
        checked = provider_id in self.mcp_tools or provider_id in self.mcp_errors
        candidate_operations = self.provider_operations(provider_id) if "mcp" in spec["transports"] else []
        covered_operations = [
            operation for operation in candidate_operations if self.mcp_covers(provider_id, operation) is True
        ] if checked else []
        missing_operations = [
            operation for operation in candidate_operations if self.mcp_covers(provider_id, operation) is False
        ] if checked else []
        return {
            "id": provider_id,
            "name": spec["name"],
            "display_name": spec.get("display_name", spec["name"]),
            "docs": spec["docs"],
            "note": spec["note"],
            "ready": self.provider_ready(provider_id),
            "transport": mode,
            "active_transport": active_transport,
            "supported_transports": spec["transports"],
            "api_configured": self.api_configured(provider_id),
            "mcp_configured": self.mcp_configured(provider_id),
            "mcp_checked": checked,
            "mcp_ready": provider_id in self.mcp_tools,
            "mcp_tool_count": len(self.mcp_tools.get(provider_id, set())),
            "mcp_candidate_count": len(candidate_operations),
            "mcp_covered_count": len(covered_operations) if checked else None,
            "mcp_missing_count": len(missing_operations) if checked else None,
            "mcp_covered_operations": covered_operations,
            "mcp_missing_operations": missing_operations,
            "mcp_error": self.mcp_errors.get(provider_id, ""),
            "mcp_checked_at": self.mcp_checked_at.get(provider_id, ""),
            "fields": fields,
        }

    def save_provider(self, payload: CrossBorderProviderUpdate) -> Dict[str, Any]:
        provider_id = payload.provider.strip().lower()
        if provider_id not in PROVIDERS:
            raise HTTPException(404, "未知跨境数据供应商")
        allowed = {field["id"]: field for field in PROVIDERS[provider_id]["fields"]}
        updates: Dict[str, str] = {}
        for field_id in payload.clear_fields:
            if field_id in allowed:
                updates[allowed[field_id]["env"]] = ""
        for field_id, value in payload.values.items():
            if field_id not in allowed:
                raise HTTPException(400, f"未知配置字段：{field_id}")
            if str(value).strip():
                updates[allowed[field_id]["env"]] = str(value).strip()
        if updates:
            self.update_env(updates)
        self.mcp_tools.pop(provider_id, None)
        self.mcp_tool_schemas.pop(provider_id, None)
        self.mcp_errors.pop(provider_id, None)
        self.mcp_checked_at.pop(provider_id, None)
        discovery = self.mcp_discovery_tasks.pop(provider_id, None)
        if discovery and not discovery.done():
            discovery.cancel()
        return self.public_provider(provider_id)

    def run_path(self, run_id: str) -> Path:
        if not re.fullmatch(r"[0-9a-f-]{36}", run_id):
            raise HTTPException(400, "无效任务 ID")
        return self.runs_dir / run_id

    def read_run(self, run_id: str) -> Dict[str, Any]:
        path = self.run_path(run_id) / "run.json"
        if not path.exists():
            raise HTTPException(404, "任务不存在")
        return json.loads(path.read_text(encoding="utf-8-sig"))

    def write_run(self, record: Dict[str, Any]) -> None:
        run_dir = self.run_path(record["id"])
        run_dir.mkdir(parents=True, exist_ok=True)
        from tools.media_storage import atomic_json
        atomic_json(run_dir / "run.json", record)
        if self._record_delivery_passed(record):
            self.delivery_verified_slugs.add(str(record.get("skill_slug") or ""))
        elif record.get("status") in {"completed", "failed"} and not any(source.get("transport") == "mock" for source in record.get("sources", [])):
            self.delivery_verified_slugs.discard(str(record.get("skill_slug") or ""))
        if record.get("status") in {"completed", "failed"}:
            self.delivery_latest_quality[str(record.get("skill_slug") or "")] = record.get("quality_status", "")
        if record.get("status") == "completed":
            self.media_storage.invalidate()

    def update_run(self, run_id: str, **updates: Any) -> Dict[str, Any]:
        record = self.read_run(run_id)
        if record.get("status") == "interrupted":
            updates.update(status="interrupted", stage="已因软件升级中断", error=record.get("error", ""))
        record.update(updates)
        record["updated_at"] = now_iso()
        self.write_run(record)
        return record

    def interrupt_for_update(self, operation_id: str) -> List[str]:
        interrupted = []
        for path in self.runs_dir.glob("*/run.json"):
            record = json.loads(path.read_text(encoding="utf-8-sig"))
            if record.get("status") not in {"queued", "running"}:
                continue
            run_id = record["id"]
            self.update_run(run_id, status="interrupted", stage="已因软件升级中断", interrupted_by_update=operation_id,
                            error="已停止本地执行，已保留输入和已生成的报告；已提交的远端请求可能继续执行。")
            task = self.tasks.get(run_id)
            if task and not task.done():
                task.cancel()
            interrupted.append(run_id)
        return interrupted

    def skill_operations(self, skill: Dict[str, Any]) -> Dict[str, str]:
        if skill["kind"] == "workflow":
            return WORKFLOW_OPERATIONS.get(skill["slug"], {})
        return {skill["provider"]: skill["operation"]}

    @staticmethod
    def _gap_detail(provider: str, operation: str, reason: str, call_id: str = "") -> Dict[str, str]:
        provider_name = PROVIDERS.get(provider, {}).get("name", provider)
        guidance = PROVIDER_RESULT_GUIDANCE.get(provider_name, {})
        operation_label = operation or "对应数据接口"
        return {
            "call_id": call_id,
            "provider": provider_name,
            "operation": operation_label,
            "reason": reason or "未取得可用数据",
            "impact": guidance.get("impact", "报告增强数据"),
            "suggestion": f"需要补充/修复 {provider_name} / {operation_label}。{guidance.get('action', '请在 API 设置中完成配置并重新验证。')}",
        }

    def public_skill(self, skill: Dict[str, Any]) -> Dict[str, Any]:
        item = dict(skill)
        item["integrated"] = bool(skill["available"])
        item["data_verified"] = skill.get("slug") in self.delivery_verified_slugs
        item["latest_quality_status"] = self.delivery_latest_quality.get(skill.get("slug"), "")
        if not skill["available"]:
            item["verified_runnable"] = False
            item["delivery_state"] = "pending"
            item["delivery_message"] = skill.get("pending_reason") or "尚未接入执行接口"
            item["recommendations"] = []
            item["runtime"] = {"ready": False, "missing_providers": [], "operations": []}
            return item
        spec = self.skill_spec(skill)
        item["execution_mode"] = spec.get("execution_mode", skill.get("kind", "direct"))
        item["report_profile"] = spec.get("report_profile", "product")
        item["ui_fields"] = spec.get("ui_fields", {"visible": ["note"], "defaults": {"site": "US", "page": 1, "limit": 20}})
        item["result_contract"] = spec.get("result_contract") or self._default_result_contract(skill)
        statuses: List[Dict[str, Any]] = []
        missing: List[str] = []
        optional_missing: List[str] = []
        recommendations: List[Dict[str, str]] = []
        for planned in self.planned_calls(skill):
            provider_id = planned["provider"]
            status = {**self.operation_status(provider_id, planned["operation"]), "call_id": planned["id"], "required": bool(planned.get("required"))}
            statuses.append(status)
            if not status["configured"]:
                (missing if planned.get("required") else optional_missing).append(provider_id)
                reason = status.get("error") or ("MCP 未覆盖该工具且未配置 API 备用通道" if status.get("mcp_coverage") is False else "未配置对应供应商凭证")
                recommendations.append(self._gap_detail(provider_id, planned["operation"], reason, planned["id"]))
        item["verified_runnable"] = bool(item["data_verified"] and not missing)
        if missing:
            item["delivery_state"] = "blocked"
            missing_names = "、".join(PROVIDERS[provider_id]["name"] for provider_id in sorted(set(missing)))
            item["delivery_message"] = f"缺少 {missing_names} 的必需接口，当前不能产出最低结果。"
        elif item["data_verified"]:
            item["delivery_state"] = "available"
            item["delivery_message"] = "已通过真实运行和最低结果契约验证。" + (" 可选增强接口仍有缺口。" if optional_missing else "")
            if item["latest_quality_status"] in {"partial", "complete_limited"}:
                item["delivery_message"] = "已取得可用结果，但部分增强数据仍缺失，请查看报告中的字段缺口。"
        else:
            item["delivery_state"] = "configured_unverified"
            item["delivery_message"] = "必需接口已配置，但尚未取得通过最低结果契约的真实结果；运行一次后自动核验。"
        item["recommendations"] = recommendations
        item["runtime"] = {
            "ready": not missing,
            "missing_providers": sorted(set(missing)),
            "optional_missing_providers": sorted(set(optional_missing)),
            "operations": statuses,
            "spec_version": self.runtime_specs_version,
            "verified_runnable": item["verified_runnable"],
            "data_verified": item["data_verified"],
            "delivery_state": item["delivery_state"],
        }
        return item

    async def create_run(self, payload: CrossBorderRunRequest) -> Dict[str, Any]:
        skill = self.by_slug.get(payload.skill_slug)
        if not skill:
            raise HTTPException(404, "技能不存在")
        if not skill["available"]:
            raise HTTPException(409, skill["pending_reason"] or "该技能暂未接入")
        if not payload.input.strip():
            raise HTTPException(400, "请输入链接、ASIN、关键词或商品数据")
        run_id = str(uuid.uuid4())
        main_input = detect_main_input(payload.input)
        self.validate_skill_input(skill, main_input, payload.parameters)
        calls = self.planned_calls(skill, main_input["type"])
        required = sorted({item["provider"] for item in calls if item.get("required")})
        transport_plan = {
            item["id"]: self.resolve_transport(item["provider"], item["operation"]) or ""
            for item in calls
        }
        missing = sorted({item["provider"] for item in calls if item.get("required") and not transport_plan[item["id"]]})
        if missing and os.getenv("CROSS_BORDER_MOCK") != "1":
            names = "、".join(PROVIDERS[item]["name"] for item in missing)
            raise HTTPException(428, f"请先配置 {names} 的 MCP 或 API")
        spec = self.skill_spec(skill)
        record = {
            "id": run_id,
            "skill_slug": skill["slug"],
            "skill_title": skill["title"],
            "status": "queued",
            "stage": "等待执行",
            "progress": 0,
            "input": payload.input.strip(),
            "user_intent": payload.input.strip(),
            "parameters": payload.parameters,
            "required_providers": required,
            "missing_providers": missing,
            "transport_plan": transport_plan,
            "report_profile": spec.get("report_profile", "product"),
            "quality_status": "pending",
            "delivery_gate": {"passed": False, "state": "pending"},
            "coverage": {},
            "evidence": [],
            "normalized_data": {},
            "enhancement_gaps": [],
            "call_plan": calls,
            "missing_sections": [],
            "runtime_spec_version": self.runtime_specs_version,
            "sources": [],
            "artifacts": [],
            "summary": "",
            "error": "",
            "created_at": now_iso(),
            "updated_at": now_iso(),
        }
        self.write_run(record)
        self.tasks[run_id] = asyncio.create_task(self.execute_run(run_id))
        return record

    @staticmethod
    def _is_transient_provider_error(exc: Exception) -> bool:
        text = str(exc).lower()
        return any(token in text for token in ("timeout", "timed out", "network", "temporar", "429", "502", "503", "504", "连接", "超时"))

    @staticmethod
    def _provider_error_message(provider_id: str, exc: Exception) -> str:
        message = str(exc)
        if "MCP使用次数已达到上限" in re.sub(r"\s+", "", message):
            provider_name = PROVIDERS[provider_id]["name"]
            return f"{provider_name} MCP 使用次数已达到上限；各供应商额度独立，请检查 {provider_name} 套餐，或配置其 API 备用通道"
        return message

    @classmethod
    def _has_business_value(cls, value: Any) -> bool:
        value = business_payload(value)
        if value is None:
            return False
        if isinstance(value, str):
            text = value.strip()
            return bool(text) and not _non_business_text(text)
        if isinstance(value, dict):
            return any(cls._has_business_value(child) for child in value.values())
        if isinstance(value, (list, tuple, set)):
            return any(cls._has_business_value(child) for child in value)
        return True

    @classmethod
    def _payload_data_issue(cls, data: Any) -> str:
        if not cls._has_business_value(data):
            return "接口调用成功，但未返回可用于报告的业务数据"
        return ""

    @staticmethod
    def _quality_status(sources: List[Dict[str, Any]]) -> str:
        if any(item.get("required") and item.get("status") in {"failed", "missing"} for item in sources):
            return "failed"
        if any(item.get("required") and item.get("status") == "no_result" for item in sources):
            return "no_result"
        if any(item.get("status") in {"failed", "no_result"} for item in sources):
            return "partial"
        if any(item.get("status") == "missing" for item in sources):
            return "complete_limited"
        return "complete"

    @staticmethod
    def _quality_stage(quality_status: str) -> str:
        return {
            "complete": "已完成",
            "complete_limited": "已完成（增强数据未配置）",
            "partial": "已完成（部分基础数据缺失）",
            "no_result": "未取得可交付结果",
            "failed": "执行失败",
        }.get(quality_status, "已完成")

    def _enhancement_gaps(self, sources: List[Dict[str, Any]]) -> List[Dict[str, str]]:
        return [
            self._gap_detail(
                str(item.get("provider", "")),
                str(item.get("operation", "")),
                str(item.get("error") or "未配置"),
                str(item.get("call_id", "")),
            )
            for item in sources
            if item.get("status") in {"missing", "no_result"} or (not item.get("required") and item.get("status") == "failed")
        ]

    @classmethod
    def _delivery_assessment(
        cls,
        skill: Dict[str, Any],
        rows: List[Dict[str, Any]],
        evidence: List[Dict[str, Any]],
        normalized_data: Dict[str, Any],
        source_quality: str,
    ) -> Dict[str, Any]:
        checked_at = now_iso()
        if skill.get("slug") == "wenmai-keepa-product-history":
            metrics = {str(key).split(".", 1)[0] for row in rows for key, value in row.items()
                       if str(key).endswith(".有效变更记录数") and isinstance(value, (int, float)) and value > 0}
            passed = bool(metrics.intersection({"Amazon价格", "新品价格", "Buy Box含运费价格", "BSR排名"}))
            missing = sorted({"BSR排名", "新品卖家数", "评分", "评论数", "Buy Box含运费价格"} - metrics)
            gaps = [{"call_id": "keepa_history_fields", "provider": "Keepa", "operation": "get-keepa-product-history",
                     "reason": "未返回有效历史：" + "、".join(missing), "impact": "对应历史指标",
                     "suggestion": "此 ASIN 的相应历史未返回；保留已取得的指标，不推算缺失值。可用 Sorftime 商品趋势、卖家精灵商品数据交叉查询。"}] if missing else []
            return {"passed": passed, "state": "verified" if passed else "no_result",
                    "quality_status": ("partial" if gaps else source_quality) if passed else "no_result",
                    "result_count": len(rows), "evidence_count": len(evidence), "min_rows": 1, "min_evidence": 1,
                    "reason": "" if passed else "未取得有效价格或 BSR 历史，商品基础信息不能代替历史趋势",
                    "gaps": gaps, "checked_at": checked_at}
        if skill.get("slug") != ALI1688_IMAGE_MATCH_SLUG:
            passed = bool(rows and evidence) and source_quality not in {"failed", "no_result"}
            return {
                "passed": passed,
                "state": "verified" if passed else "no_result",
                "quality_status": source_quality if passed else "no_result",
                "result_count": len(rows),
                "evidence_count": len(evidence),
                "min_rows": 1,
                "min_evidence": 1,
                "reason": "" if passed else "没有形成至少 1 条带可追溯证据的业务结果",
                "gaps": [] if passed else [{
                    "call_id": "minimum_result",
                    "provider": str(skill.get("provider") or "核心数据源"),
                    "operation": str(skill.get("operation") or "最低结果契约"),
                    "reason": "接口请求结束，但没有形成业务结果或有效证据",
                    "impact": "核心结论和结构化结果",
                    "suggestion": "请检查输入、站点、套餐额度和对应工具的数据权限；确认接口能返回至少 1 条实际业务记录后重新运行。",
                }],
                "checked_at": checked_at,
            }

        candidates = normalized_data.get("candidates") if isinstance(normalized_data, dict) else []
        candidates = candidates if isinstance(candidates, list) else []
        required_groups = (
            ("product_id",), ("title",), ("photo", "image_url"), ("url",),
            ("similarity", "visual_match_score"),
        )

        def present(value: Any) -> bool:
            return value not in (None, "", [], {})

        valid = [
            row for row in candidates if isinstance(row, dict)
            and row.get("verification_status") == "verified"
            and all(any(present(row.get(field)) for field in group) for group in required_groups)
        ]
        if not valid or not evidence:
            return {
                "passed": False,
                "state": "no_result",
                "quality_status": "no_result",
                "result_count": len(valid),
                "evidence_count": len(evidence),
                "min_rows": 1,
                "min_evidence": 1,
                "reason": "没有形成至少 1 条完成图片与商品信息核验的 1688 候选",
                "gaps": [{
                    "call_id": "minimum_verified_candidate",
                    "provider": "Sorftime",
                    "operation": "ali1688-product-search-from-image + ali1688-similar-product",
                    "reason": "两路检索或图片核验后没有合格候选",
                    "impact": "Amazon 商品与 1688 同款对比结果",
                    "suggestion": "先检查 Sorftime 两个检索工具的额度与返回数据；扩大检索页数或优化中文商品名后重试。若持续无结果，再补充其他 1688 图搜接口。",
                }],
                "checked_at": checked_at,
            }

        requested = int((normalized_data.get("filter_stats") or {}).get("requested") or len(candidates))
        enhancement_fields = {
            "price": "价格", "min_order_quantity": "起订量", "sales_of_30d": "近30天销量",
            "repurchase_rate": "复购率", "service_score": "服务评分", "store_name": "供应商",
            "shipping_origin": "发货地", "shipping_time": "发货时效",
        }
        missing_counts = {
            field: sum(not present(row.get(field)) for row in valid)
            for field in enhancement_fields
        }
        missing_counts = {field: count for field, count in missing_counts.items() if count}
        gaps: List[Dict[str, str]] = []
        if len(valid) < requested:
            gaps.append({
                "call_id": "candidate_shortfall",
                "provider": "Sorftime",
                "operation": "ali1688-product-search-from-image + ali1688-similar-product",
                "reason": f"请求 {requested} 条，实际取得 {len(valid)} 条完成核验的候选",
                "impact": "候选覆盖数量",
                "suggestion": "扩大检索页数、优化商品中文名称，并检查 Sorftime 图搜与相似商品接口额度。",
            })
        if missing_counts:
            detail = "、".join(f"{enhancement_fields[field]} {count}/{len(valid)} 条缺失" for field, count in missing_counts.items())
            gaps.append({
                "call_id": "candidate_detail_fields",
                "provider": "Sorftime / Onebound",
                "operation": "ali1688-product-request / 1688-item-get",
                "reason": detail,
                "impact": "采购价格、MOQ、销量、供应商和发货信息",
                "suggestion": "先确认 Sorftime ali1688-product-request 的详情字段权限；若仍缺失，请配置 Onebound 1688-item-get 补全 SKU、阶梯价、库存、店铺与发货信息。",
            })
        partial = bool(gaps) or source_quality in {"partial", "complete_limited", "no_result"}
        return {
            "passed": True,
            "state": "partial" if partial else "verified",
            "quality_status": "partial" if partial else "complete",
            "result_count": len(valid),
            "evidence_count": len(evidence),
            "requested_count": requested,
            "missing_field_counts": missing_counts,
            "reason": "已有可对比候选，但数量或采购详情仍不完整" if partial else "已满足最低结果和字段契约",
            "gaps": gaps,
            "checked_at": checked_at,
        }

    async def _fallback_product_detail(self, params: Dict[str, Any]) -> Any:
        if not self.resolve_transport("sellersprite", "asin-detail"):
            raise RuntimeError("SellerSprite 商品详情回退未配置")
        return await self.call_provider("sellersprite", "asin-detail", params)

    @staticmethod
    def _first_payload_row(payload: Any) -> Dict[str, Any]:
        rows = flatten_rows(payload, 1)
        return dict(rows[0]) if rows else {}

    @staticmethod
    def _ali1688_product_id(row: Dict[str, Any]) -> str:
        for key in ("product_id", "offer_id", "item_id", "id"):
            value = str(row.get(key) or "").strip()
            if re.fullmatch(r"\d{8,16}", value):
                return value
        match = re.search(r"/offer/(\d{8,16})", str(row.get("url") or ""))
        return match.group(1) if match else ""

    @staticmethod
    def _ali1688_search_name(title: str) -> str:
        value = re.sub(r"\s+", " ", str(title or "")).strip()
        first_phrase = re.split(r"[,，;；|]", value, maxsplit=1)[0].strip()
        return (first_phrase or value)[:120]

    @classmethod
    def _ranked_ali1688_rows(cls, payload: Any) -> List[Dict[str, Any]]:
        ranked: List[Dict[str, Any]] = []
        seen: set[str] = set()
        for row in flatten_rows(payload):
            row = cls._normalize_ali1688_detail(row)
            product_id = cls._ali1688_product_id(row)
            if not product_id or product_id in seen:
                continue
            seen.add(product_id)
            ranked.append({**row, "product_id": product_id})
        return ranked

    @staticmethod
    def _merge_nonblank(base: Dict[str, Any], extra: Dict[str, Any]) -> Dict[str, Any]:
        merged = dict(base)
        for key, value in extra.items():
            if value not in (None, "", [], {}):
                merged[key] = value
        return merged

    @staticmethod
    def _normalize_ali1688_detail(row: Dict[str, Any]) -> Dict[str, Any]:
        """Normalize Sorftime's JSON-string fields and unavailable-value placeholders."""
        normalized = dict(row)
        collection_fields = (
            "service_score_detail", "wholesale_price_range", "seller_identities", "offer_identities",
        )
        for key in collection_fields:
            value = normalized.get(key)
            if isinstance(value, str) and value.strip().startswith(("[", "{")):
                try:
                    normalized[key] = json.loads(value)
                except json.JSONDecodeError:
                    pass

        score_detail = normalized.get("service_score_detail")
        if isinstance(score_detail, list) and score_detail and all(
            isinstance(item, dict) and float(item.get("score") or 0) == 0 for item in score_detail
        ):
            normalized["service_score_detail"] = None

        origin = str(normalized.get("shipping_origin") or "").strip()
        shipping_time = str(normalized.get("shipping_time") or "").strip()
        if origin and shipping_time == origin:
            normalized["shipping_time"] = None
        elif shipping_time:
            shipping_match = re.fullmatch(r"shipIn(\d+)Hours", shipping_time, re.I)
            if shipping_match:
                normalized["shipping_time"] = f"{shipping_match.group(1)}小时内发货"

        price_range = normalized.get("wholesale_price_range")
        detail_unavailable = not any((
            str(normalized.get("store_name") or "").strip(),
            origin,
            price_range if isinstance(price_range, list) else None,
        ))
        if detail_unavailable:
            for key in (
                "price", "service_score", "sales_of_30d", "repurchase_rate", "review_count",
                "score", "sku_count", "min_order_quantity", "stock_count",
            ):
                if normalized.get(key) in (0, 0.0, "0", "0.0"):
                    normalized[key] = None
        return normalized

    @classmethod
    def _merge_ali1688_detail(cls, candidate: Dict[str, Any], detail: Dict[str, Any]) -> Dict[str, Any]:
        detail = cls._normalize_ali1688_detail(detail)
        merged = cls._merge_nonblank(candidate, detail)
        sources = dict(candidate.get("field_sources") or {})
        for field in ("price", "sales_of_30d", "repurchase_rate", "min_order_quantity", "service_score"):
            if detail.get(field) not in (None, "", [], {}):
                sources[field] = "detail"
            elif candidate.get(field) not in (None, "", [], {}):
                sources.setdefault(field, "search")
        merged["field_sources"] = sources
        return merged

    @classmethod
    def _ali1688_supplier_verification(cls, candidate: Dict[str, Any], payload: Any) -> Dict[str, Any]:
        body = payload.get("data", payload) if isinstance(payload, dict) else payload
        detail = cls._first_payload_row(body) if isinstance(body, (dict, list)) and body else {}
        product_id = cls._ali1688_product_id(detail)
        name = str(detail.get("store_name") or "").strip()
        if payload is None:
            status, reason = "request_failed", "供应商详情请求失败"
        elif not detail:
            status, reason = "no_data", "供应商详情暂无数据"
        elif product_id != str(candidate.get("product_id") or ""):
            status, reason = "identity_unconfirmed", "详情商品 ID 未确认一致"
        elif not name:
            status, reason = "missing_field", "详情未提供供应商名称"
        else:
            status, reason = "confirmed", "同一商品详情已确认店铺名称"
        return {
            "status": status, "reason": reason,
            "name": name if status == "confirmed" else None,
            "source": "Sorftime 商品详情",
            "search_name_unverified": candidate.get("store_name") or None,
        }

    @staticmethod
    def _ali1688_filter_low_prices(candidates: List[Dict[str, Any]], enabled: bool, minimum_price: Optional[float] = None) -> tuple[List[Dict[str, Any]], Dict[str, Any]]:
        info: Dict[str, Any] = {"enabled": enabled, "before_count": len(candidates), "excluded": []}
        if not enabled:
            return candidates, info
        prices: Dict[int, float] = {}
        for index, row in enumerate(candidates):
            value = row.get("price")
            if value is None or isinstance(value, bool) or str(value).strip() == "":
                continue
            try:
                price = float(value)
            except (TypeError, ValueError):
                continue
            if math.isfinite(price) and price >= 0:
                prices[index] = price
        minimum_price = float(minimum_price) if minimum_price not in (None, "") else None
        average = statistics.mean(prices.values()) if prices and minimum_price is None else None
        threshold = minimum_price if minimum_price is not None else (average * 0.15 if average is not None else None)
        mode = "minimum" if minimum_price is not None else "mean"
        kept: List[Dict[str, Any]] = []
        for index, row in enumerate(candidates):
            if index in prices and threshold is not None and prices[index] < threshold:
                info["excluded"].append({**{key: row.get(key) for key in ("product_id", "title", "price")},
                                         "reason": "低于用户最低价" if mode == "minimum" else "低于候选均价的 15%"})
            else:
                kept.append({**row, "screening_price": prices.get(index)})
        info.update(sample_count=len(prices) if mode == "mean" else 0, missing_price_count=len(candidates) - len(prices),
                    minimum_price=minimum_price, below_minimum_count=len(info["excluded"]) if mode == "minimum" else 0,
                    mode=mode, mean_ratio=0.15 if mode == "mean" else None,
                    average=average, threshold=threshold, eligible_count=len(kept),
                    min_price=min(prices.values()) if prices else None,
                    max_price=max(prices.values()) if prices else None)
        return kept, info

    @staticmethod
    def _ali1688_low_price_note(normalized: Dict[str, Any]) -> str:
        info = normalized.get("low_price_filter") or {}
        if not info.get("enabled"):
            return ""
        verification_label = "图片与商品信息核验" if info.get("verification_version") == "visual_v1" else "双路命中及同类商品核验"
        if info.get("mode") == "minimum":
            return (
                f"已开启剔除引流款：仅按用户最低价 {info['minimum_price']:.4f} 元筛选，不计算均价、不叠加均价门槛。"
                f"去重候选 {info['before_count']} 条，排除低于最低价的 {len(info['excluded'])} 条，剩余 {info['eligible_count']} 条；"
                f"缺失或无效价格 {info['missing_price_count']} 条保留。仍须通过{verification_label}，最多展示 {info.get('requested', info['eligible_count'])} 条，不补位。"
            )
        minimum_note = (
            f"先按用户最低价 {info['minimum_price']:.4f} 元排除 {info.get('below_minimum_count', 0)} 条，低于最低价的商品不参与均价计算。"
            if info.get("minimum_price") is not None else ""
        )
        if info.get("average") is None:
            return "已开启剔除引流款；" + minimum_note + f"剩余候选没有可计算的价格，跳过均价筛选；仍须通过{verification_label}。"
        return (
            f"已开启剔除引流款：{minimum_note}按去重候选池 {info['before_count']} 条中满足最低价条件的 {info['sample_count']} 个有效检索价格一次计算，"
            f"平均价 {info['average']:.4f} 元，剔除低于均价 {info.get('mean_ratio', 0.5):.0%}（{info['threshold']:.4f} 元）的商品；"
            f"价格范围 {info['min_price']:.4f}–{info['max_price']:.4f} 元；"
            f"已排除 {len(info['excluded'])} 条，剩余候选 {info['eligible_count']} 条，再通过{verification_label}，按综合评分最多选取 {info.get('requested', info['eligible_count'])} 条，不补位。"
            f"缺失或无效价格 {info['missing_price_count']} 条保留且不参与均价；仅按价格筛选，不判断品类或商家意图。"
        )

    @classmethod
    def _ali1688_matches(
        cls,
        image_rows: List[Dict[str, Any]],
        name_rows: List[Dict[str, Any]],
        limit: int,
    ) -> List[Dict[str, Any]]:
        image_by_id = {row["product_id"]: (index, row) for index, row in enumerate(image_rows, start=1)}
        name_by_id = {row["product_id"]: (index, row) for index, row in enumerate(name_rows, start=1)}
        image_count = max(1, len(image_rows))
        name_count = max(1, len(name_rows))
        candidates: List[Dict[str, Any]] = []
        eligible_ids = image_by_id.keys() | name_by_id.keys()

        for product_id in eligible_ids:
            image_match = image_by_id.get(product_id)
            image_rank, image_row = image_match if image_match else (None, {})
            name_match = name_by_id.get(product_id)
            name_rank, name_row = name_match if name_match else (None, {})
            image_score = round(100.0 * (image_count - image_rank + 1) / image_count, 1) if image_rank else 0.0
            name_score = round(100.0 * (name_count - name_rank + 1) / name_count, 1) if name_rank else 0.0
            similarity = round(ALI1688_IMAGE_WEIGHT * image_score + ALI1688_NAME_WEIGHT * name_score, 1)
            merged = cls._merge_nonblank(name_row, image_row)
            matched_by = []
            if image_match:
                matched_by.append("image_search")
            if name_match:
                matched_by.append("name_search")
            merged.update({
                "product_id": product_id,
                "similarity": similarity,
                "image_rank": image_rank,
                "name_rank": name_rank,
                "image_match_score": image_score if image_rank else None,
                "name_match_score": name_score if name_rank else None,
                "matched_by": matched_by,
            })
            candidates.append(merged)

        def numeric(value: Any) -> float:
            try:
                return float(value)
            except (TypeError, ValueError):
                return -1.0

        candidates.sort(key=lambda row: (
            -numeric(row.get("similarity")),
            int(row.get("image_rank") or 10_000),
            -numeric(row.get("sales_of_30d")),
            -numeric(row.get("service_score")),
        ))
        return candidates[:limit]

    @staticmethod
    def _ali1688_normalized_title(value: str) -> str:
        text = re.sub(r"\s+", "", str(value or "").lower())
        aliases = {
            "磁吸": "磁性",
            "干衣机": "烘干机",
            "干燥器": "烘干机",
            "排气": "通风",
            "排风": "通风",
            "接头": "连接器",
            "接驳": "连接器",
        }
        for source, target in aliases.items():
            text = text.replace(source, target)
        return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", text)

    @classmethod
    def _ali1688_title_relevance(cls, query: str, title: str) -> float:
        normalized_query = cls._ali1688_normalized_title(query)
        normalized_title = cls._ali1688_normalized_title(title)
        if not normalized_query or not normalized_title:
            return 0.0
        if re.search(r"[\u4e00-\u9fff]", normalized_query):
            query_tokens = {normalized_query[index:index + 2] for index in range(max(1, len(normalized_query) - 1))}
            title_tokens = {normalized_title[index:index + 2] for index in range(max(1, len(normalized_title) - 1))}
        else:
            query_tokens = set(re.findall(r"[a-z0-9]+", str(query).lower()))
            title_tokens = set(re.findall(r"[a-z0-9]+", str(title).lower()))
        return round(100.0 * len(query_tokens & title_tokens) / max(1, len(query_tokens)), 1)

    @classmethod
    def _ali1688_title_core_match(cls, query: str, title: str) -> bool:
        normalized_query = cls._ali1688_normalized_title(query)
        normalized_title = cls._ali1688_normalized_title(title)
        for anchor in ("磁性", "烘干机"):
            if anchor in normalized_query and anchor not in normalized_title:
                return False
        return True

    async def _execute_ali1688_image_match(self, run_id: str, record: Dict[str, Any], skill: Dict[str, Any]) -> None:
        main_input = detect_main_input(record["input"])
        parameters = dict(record.get("parameters") or {})
        site = str(parameters.get("site") or "US").upper()
        limit = int(parameters.get("limit") or ALI1688_DEFAULT_RESULT_LIMIT)
        search_pages = int(parameters.get("search_pages") or ALI1688_DEFAULT_SEARCH_PAGES)
        raw: Dict[str, Any] = {"input": main_input, "parameters": parameters, "calls": {}, "sources": {}}
        sources: List[Dict[str, Any]] = []

        async def tracked_call(
            call_id: str,
            provider_id: str,
            operation: str,
            call_parameters: Dict[str, Any],
            required: bool,
        ) -> Any:
            selected_transport = self.resolve_transport(provider_id, operation)
            if os.getenv("CROSS_BORDER_MOCK") == "1":
                selected_transport = "mock"
            source = {
                "call_id": call_id,
                "provider": PROVIDERS[provider_id]["name"],
                "operation": operation,
                "required": required,
                "transport": selected_transport or "",
                "fetched_at": now_iso(),
                "status": "pending",
                "error": "",
            }
            if not selected_transport:
                source.update(status="missing", error="未配置对应供应商凭证")
                data: Any = {"error": source["error"]}
            else:
                try:
                    attempts = 2 if call_id in {"target_asin", "target_1688"} else 1
                    for attempt in range(attempts):
                        source["attempts"] = attempt + 1
                        try:
                            data = await self.call_provider(provider_id, operation, call_parameters)
                            break
                        except Exception as exc:
                            retryable = self._is_transient_provider_error(exc) or (
                                isinstance(exc, MCPUnavailableError) and str(exc) == "MCP 返回格式无效"
                            )
                            if attempt + 1 == attempts or not retryable:
                                raise
                            self.update_run(run_id, stage="目标商品信息请求暂时异常，正在重试（2/2）", progress=8)
                            await asyncio.sleep(0.35)
                    issue = self._payload_data_issue(data)
                    source["status"] = "no_result" if issue else "ok"
                    source["error"] = issue
                    if isinstance(data, dict) and data.get("_transport"):
                        source["transport"] = data["_transport"]
                except Exception as exc:
                    source.update(status="failed", error=self._provider_error_message(provider_id, exc)[:500])
                    data = {"error": source["error"]}
            sources.append(source)
            raw["calls"][call_id] = safe_json(data)
            raw["sources"].setdefault(provider_id, {})[call_id] = safe_json(data)
            return data if source["status"] in {"ok", "no_result"} else None

        async def tracked_ai(call_id: str, prompt: str, images: Optional[List[Dict[str, str]]] = None) -> Any:
            source = {
                "call_id": call_id,
                "provider": "工作台 AI",
                "operation": call_id,
                "required": False,
                "transport": "chat",
                "fetched_at": now_iso(),
                "status": "pending",
                "error": "",
            }
            callback = self.ai_vision if images is not None else self.ai_summary
            if images is not None:
                source["images"] = images
                source["transport"] = "vision"
            if not callback:
                source.update(status="missing", error="工作台图片核验未配置" if images is not None else "工作台 AI 未配置")
                data: Any = {"error": source["error"]}
            else:
                try:
                    generated = (await callback(prompt, images) if images is not None else await callback(prompt)).strip()
                    match = re.search(r"\{.*\}", generated, re.S)
                    data = json.loads(match.group(0) if match else generated)
                    if not isinstance(data, dict):
                        raise ValueError("核验结果不是 JSON 对象")
                    source["status"] = "ok"
                except Exception as exc:
                    if call_id.startswith("semantic_verification"):
                        warning = str(exc)[:500] or "AI 未返回可解析的 JSON"
                        source.update(status="ok", transport="local", warning=f"{warning}；已使用本地标题规则")
                        data = {"fallback": "local_title_rules", "warning": source["warning"]}
                    else:
                        source.update(status="failed", error=str(exc)[:500])
                        data = {"error": source["error"]}
            sources.append(source)
            raw["calls"][call_id] = safe_json(data)
            raw["sources"].setdefault("workbench_ai", {})[call_id] = safe_json(data)
            return data if source["status"] == "ok" else None

        try:
            self.update_run(run_id, status="running", stage="正在解析目标商品", progress=8)
            override_name = str(parameters.get("product_name") or "").strip()
            if main_input["type"] == "asin":
                payload = await tracked_call(
                    "target_asin", "sellersprite", "asin-detail",
                    {"asin": main_input["value"], "site": site, "marketplace": site}, True,
                )
                target_row = self._first_payload_row(payload)
                target = {
                    "input_type": "asin",
                    "id": main_input["value"],
                    "title": override_name or target_row.get("title"),
                    "image_url": target_row.get("zoomImageUrl") or target_row.get("imageUrl"),
                    "url": target_row.get("asinUrl") or f"https://www.amazon.com/dp/{main_input['value']}",
                    "brand": target_row.get("brand"),
                    "source": "SellerSprite 卖家精灵",
                }
            elif main_input["type"] == "product_id":
                payload = await tracked_call(
                    "target_1688", "sorftime", "ali1688-product-request",
                    {"product_id": main_input["value"]}, True,
                )
                target_row = self._first_payload_row(payload)
                target = {
                    "input_type": "product_id",
                    "id": main_input["value"],
                    "title": override_name or target_row.get("title"),
                    "image_url": target_row.get("photo") or target_row.get("image_url"),
                    "url": target_row.get("url") or f"https://detail.1688.com/offer/{main_input['value']}.html",
                    "source": "Sorftime",
                }
            else:
                target = {
                    "input_type": "image_url",
                    "id": "",
                    "title": override_name,
                    "image_url": main_input["value"],
                    "url": main_input["value"],
                    "source": "用户输入",
                }
            if not target.get("title") or not target.get("image_url"):
                failed_sources = [item for item in sources if item["required"] and item["status"] != "ok"]
                if failed_sources:
                    errors = "；".join(f"{item['provider']}：{item['error']}" for item in failed_sources)
                    raise RuntimeError(f"目标商品信息获取失败：{errors}")
                raise RuntimeError("无法从目标商品中取得标题和主图，请检查商品 ID 或改用公开图片 URL 并填写商品名称")
            target_title = str(target["title"])
            profile_path = self.match_profiles_dir / f"{site}-{main_input['value']}.json" if main_input["type"] == "asin" and re.fullmatch(r"[A-Z]{2}", site) else None
            profile = json.loads(profile_path.read_text(encoding="utf-8")) if profile_path and profile_path.exists() else {}
            target["search_name"] = self._ali1688_search_name(target_title)
            target["search_name_method"] = "用户输入" if override_name else "原始标题"
            if not override_name and profile.get("search_name"):
                target["search_name"] = profile["search_name"]
                target["search_name_method"] = "同 ASIN 固定检索词"
            elif not override_name and not re.search(r"[\u4e00-\u9fff]", target_title) and os.getenv("CROSS_BORDER_MOCK") != "1":
                translated = await tracked_ai(
                    "name_normalization",
                    "请把下面的商品标题提炼为一个适合在1688搜索的简短中文商品名称。保留商品本体、用途和决定是否同款的关键结构；删除品牌、型号、兼容机型和营销形容词。"
                    "只输出JSON：{\"search_name\":\"中文商品名称\"}。\n商品标题：" + target_title,
                )
                translated_name = str((translated or {}).get("search_name") or "").strip()
                if translated_name:
                    target["search_name"] = translated_name[:60]
                    target["search_name_method"] = "工作台 AI 中文提炼"
            if profile_path and (override_name or not profile.get("search_name")):
                from .media_storage import atomic_json
                profile.update(asin=main_input["value"], site=site, search_name=target["search_name"])
                atomic_json(profile_path, profile)
            raw["target"] = target

            image_rows: List[Dict[str, Any]] = []
            name_rows: List[Dict[str, Any]] = []
            image_ids: set[str] = set()
            name_ids: set[str] = set()
            pages_fetched = 0
            for page in range(1, search_pages + 1):
                search_progress = 18 + round(page / search_pages * 38)
                self.update_run(run_id, stage=f"正在进行图片与名称双重检索（第 {page}/{search_pages} 页）", progress=search_progress)
                image_payload, name_payload = await asyncio.gather(
                    tracked_call(
                        f"image_search_p{page}", "sorftime", "ali1688-product-search-from-image",
                        {"image_url": target["image_url"], "page": page}, page == 1,
                    ),
                    tracked_call(
                        f"name_search_p{page}", "sorftime", "ali1688-similar-product",
                        {"search_name": target["search_name"], "page": page}, page == 1,
                    ),
                )
                if page == 1 and (image_payload is None or name_payload is None):
                    errors = "；".join(item["error"] for item in sources if item["required"] and item["status"] != "ok")
                    raise RuntimeError(f"核心数据获取失败：{errors or '图片或名称检索不可用'}")
                page_image_rows = self._ranked_ali1688_rows(image_payload) if image_payload is not None else []
                page_name_rows = self._ranked_ali1688_rows(name_payload) if name_payload is not None else []
                new_count = 0
                for row in page_image_rows:
                    if row["product_id"] not in image_ids:
                        image_ids.add(row["product_id"])
                        image_rows.append(row)
                        new_count += 1
                for row in page_name_rows:
                    if row["product_id"] not in name_ids:
                        name_ids.add(row["product_id"])
                        name_rows.append(row)
                        new_count += 1
                pages_fetched = page
                if new_count == 0:
                    break

            all_candidates = self._ali1688_matches(
                image_rows,
                name_rows,
                len(image_ids | name_ids),
            )
            candidate_by_id = {row["product_id"]: row for row in all_candidates}
            history_audit = []
            history_refresh_limit = min(ALI1688_MAX_RESULT_LIMIT, max(20, limit * 5))
            for saved in profile.get("candidates", [])[:history_refresh_limit]:
                product_id = str(saved.get("product_id") or "")
                if not re.fullmatch(r"\d{8,16}", product_id):
                    continue
                payload = await tracked_call(f"history_detail_{product_id}", "sorftime", "ali1688-product-request", {"product_id": product_id}, False)
                fresh = self._first_payload_row(payload)
                fresh_id = str(fresh.get("product_id") or fresh.get("offer_id") or "")
                if fresh_id == product_id and fresh.get("title") and (fresh.get("photo") or fresh.get("image_url")):
                    row = candidate_by_id.get(product_id, {"product_id": product_id, "matched_by": []})
                    row = {**self._merge_ali1688_detail(row, fresh), "historical_candidate": True, "history_refreshed": True}
                    candidate_by_id[product_id] = row
                    history_audit.append({"product_id": product_id, "status": "refreshed"})
                elif product_id in candidate_by_id:
                    candidate_by_id[product_id]["historical_candidate"] = True
                    history_audit.append({"product_id": product_id, "status": "current_search_only", "reason": "详情未确认，使用本次检索数据重新核验"})
                else:
                    history_audit.append({"product_id": product_id, "status": "pending", "reason": "本次未取得可确认的商品详情，不沿用历史数据展示"})
            all_candidates = list(candidate_by_id.values())
            all_candidates, low_price_filter = self._ali1688_filter_low_prices(
                all_candidates, parameters.get("exclude_low_price", "否") == "是",
                parameters.get("minimum_price"),
            )
            low_price_filter["requested"] = limit
            low_price_filter["verification_version"] = "visual_v1"
            price_eligible_count = len(all_candidates)
            from .ali1688_matching import verify_candidates
            all_candidates.sort(key=lambda row: (-int(bool(row.get("historical_candidate"))), -float(row.get("similarity") or 0)))
            reviewed_candidates = await verify_candidates(
                target, all_candidates, tracked_ai,
                lambda done, total: self.update_run(run_id, stage=f"正在核验真实图片与商品信息（{done}/{total}）", progress=60),
            )
            semantic_passed_count = sum(bool(row.get("semantic_passed")) for row in reviewed_candidates)
            candidates = sorted(
                (row for row in reviewed_candidates if row.get("semantic_passed")),
                key=lambda row: (-float(row.get("similarity") or 0), row["product_id"]),
            )[:limit]
            scored_candidate_count = len(all_candidates)
            semantic_review_required = sum(not row.get("semantic_passed") for row in candidates)
            self.update_run(run_id, stage="正在补全候选商品与供应商信息", progress=64)
            semaphore = asyncio.Semaphore(ALI1688_DETAIL_CONCURRENCY)

            async def enrich(index: int, candidate: Dict[str, Any]) -> Dict[str, Any]:
                async with semaphore:
                    detail_payload = await tracked_call(
                        f"detail_{index}", "sorftime", "ali1688-product-request",
                        {"product_id": candidate["product_id"]}, False,
                    )
                supplier = self._ali1688_supplier_verification(candidate, detail_payload)
                detail = self._normalize_ali1688_detail(self._first_payload_row(detail_payload))
                if self._ali1688_product_id(detail) != candidate["product_id"]:
                    detail = {}
                enriched = self._merge_ali1688_detail(candidate, detail)
                for verified_field in ("title", "photo", "image_url"):
                    if candidate.get(verified_field):
                        enriched[verified_field] = candidate[verified_field]
                field_warnings: List[str] = []
                for field, label in (("price", "价格"), ("sales_of_30d", "近30天销量"),
                                     ("repurchase_rate", "复购率"), ("min_order_quantity", "起订量"), ("service_score", "服务评分")):
                    if enriched["field_sources"].get(field) == "search":
                        field_warnings.append(f"{label}：保留本次检索值，详情未确认" + ("；参与价格筛选" if field == "price" else ""))
                for field, label in (
                    ("shipping_origin", "发货地"),
                    ("shipping_time", "发货时效"),
                ):
                    if detail.get(field) in (None, "", [], {}):
                        if candidate.get(field) not in (None, "", [], {}):
                            field_warnings.append(f"{label}：搜索列表有值，但详情接口未确认，未作为正式数据展示")
                        enriched[field] = None
                enriched["store_name"] = supplier["name"]
                enriched["supplier_verification"] = supplier
                if supplier["status"] != "confirmed":
                    field_warnings.append(supplier["reason"])
                    if supplier["search_name_unverified"]:
                        field_warnings.append("供应商：搜索列表有值，但详情未确认，未作为正式数据展示")
                identities: List[Any] = []
                for identity_group in (enriched.get("seller_identities"), enriched.get("offer_identities")):
                    if isinstance(identity_group, list):
                        identities.extend(identity_group)
                enriched["merchant_identities"] = list(dict.fromkeys(identities))
                enriched["field_warnings"] = field_warnings
                return enriched

            if candidates:
                candidates = list(await asyncio.gather(*(enrich(index, row) for index, row in enumerate(candidates, start=1))))
            final_price_excluded = []
            if low_price_filter.get("enabled") and low_price_filter.get("threshold") is not None:
                kept = []
                for row in candidates:
                    price = row.get("price")
                    if isinstance(price, (int, float)) and not isinstance(price, bool) and 0 <= price < low_price_filter["threshold"]:
                        final_price_excluded.append({"product_id": row["product_id"], "price": price, "reason": "最新详情价格低于本次价格门槛"})
                    else:
                        kept.append(row)
                candidates = kept
            low_price_filter["final_price_excluded"] = final_price_excluded
            for display_index, candidate in enumerate(candidates, start=1):
                candidate["display_index"] = display_index
            low_price_filter["returned"] = len(candidates)
            semantic_review_required = sum(not row.get("semantic_passed") for row in candidates)
            if profile_path:
                from .media_storage import atomic_json
                latest = json.loads(profile_path.read_text(encoding="utf-8"))
                saved_by_id = {str(r["product_id"]): r for r in latest.get("candidates", [])}
                for row in candidates:
                    saved_by_id[row["product_id"]] = {**saved_by_id.get(row["product_id"], {}), "product_id": row["product_id"], "last_verified_run": run_id}
                latest["candidates"] = list(saved_by_id.values())
                atomic_json(profile_path, latest)
            comparison = {
                "target_product": target,
                "candidates": candidates,
                "low_price_filter": low_price_filter,
                "history_revalidation": history_audit,
                "verification_audit": [{key: row.get(key) for key in ("product_id", "title", "matched_by", "historical_candidate", "verification_status", "visual_match_score", "name_content_score", "similarity", "semantic_reason")} for row in reviewed_candidates],
                "filter_stats": {
                    "visual_verification": True,
                    "strict_dual_verification": False,
                    "verification_pending": sum(r.get("verification_status") == "pending" for r in reviewed_candidates),
                    "history_candidates": len(history_audit),
                    "price_eligible_count": price_eligible_count,
                    "single_route_excluded": 0,
                    "semantic_excluded": len(reviewed_candidates) - semantic_passed_count,
                    "requested": limit,
                    "image_candidates": len(image_rows),
                    "name_candidates": len(name_rows),
                    "id_overlap": len(image_ids & name_ids),
                    "scored_candidates": scored_candidate_count,
                    "reviewed_candidates": len(reviewed_candidates),
                    "semantic_candidates": semantic_passed_count,
                    "semantic_review_required": semantic_review_required,
                    "dual_hits": sum(
                        set(row.get("matched_by") or []) == {"image_search", "name_search"}
                        for row in candidates
                    ),
                    "image_only_hits": sum(
                        row.get("matched_by") == ["image_search"] for row in candidates
                    ),
                    "name_only_hits": sum(
                        row.get("matched_by") == ["name_search"] for row in candidates
                    ),
                    "high_image_hits": sum(
                        "name_search" not in (row.get("matched_by") or [])
                        and float(row.get("image_match_score") or 0) >= ALI1688_HIGH_IMAGE_SCORE
                        for row in candidates
                    ),
                    "returned": len(candidates),
                    "shortfall": max(0, limit - len(candidates)),
                    "unscored_image_candidates": max(0, len(image_rows) - len(candidates)),
                    "pages_fetched": pages_fetched,
                    "search_pages_limit": search_pages,
                },
                "scoring": {
                    "label": "综合匹配评分",
                    "method": "真实图片结构匹配分 70% + 商品名称与用途匹配分 30%（模型评估，非相似概率）",
                    "strict_dual_hit": False,
                    "high_image_score_threshold": ALI1688_HIGH_IMAGE_SCORE,
                },
            }
            raw["comparison"] = comparison
            if comparison["filter_stats"]["verification_pending"]:
                sources.append({"call_id": "verification_pending", "provider": "工作台 AI", "operation": "图片与商品信息核验", "required": False, "status": "missing", "transport": "vision", "error": "部分候选未完成图片核验，已单独保留待核验记录，未作为合格结果展示"})
            required_failed = [item for item in sources if item.get("required") and item["status"] in {"failed", "missing"}]
            if required_failed:
                details = "；".join(f"{item['provider']} {item['operation']}: {item['error']}" for item in required_failed)
                raise RuntimeError(f"核心数据获取失败：{details}")
            coverage = {
                "total_calls": len(sources),
                "successful_calls": sum(item["status"] == "ok" for item in sources),
                "required_calls": sum(bool(item.get("required")) for item in sources),
                "required_successful": sum(bool(item.get("required")) and item["status"] == "ok" for item in sources),
                "supplemental_missing": [item["call_id"] for item in sources if not item.get("required") and item["status"] != "ok"],
            }
            quality_status = self._quality_status(sources)
            self.update_run(run_id, stage="正在生成可视化货源对比", progress=82, sources=sources, coverage=coverage, quality_status=quality_status)
            artifacts, summary, result_meta = await self.build_artifacts(run_id, skill, raw, sources, coverage)
            quality_status = result_meta["quality_status"]
            self.update_run(
                run_id,
                status="completed",
                stage=self._quality_stage(quality_status),
                progress=100,
                artifacts=artifacts,
                summary=summary,
                sources=sources,
                coverage=coverage,
                quality_status=quality_status,
                evidence=result_meta["evidence"],
                missing_sections=result_meta["missing_sections"],
                normalized_data=result_meta["normalized_data"],
                enhancement_gaps=result_meta["enhancement_gaps"],
                delivery_gate=result_meta["delivery_gate"],
            )
        except asyncio.CancelledError:
            self.update_run(run_id, status="cancelled", stage="已取消", error="用户已取消任务")
        except Exception as exc:
            self.update_run(
                run_id,
                status="failed",
                stage="执行失败",
                error=str(exc)[:1000],
                sources=sources,
                quality_status="failed",
                enhancement_gaps=self._enhancement_gaps(sources),
            )
        finally:
            self.tasks.pop(run_id, None)
            self.cancelled.discard(run_id)

    @staticmethod
    def _business_asins(data: Any, limit: int = 3) -> List[str]:
        result: List[str] = []
        def visit(value: Any) -> None:
            if len(result) >= limit:
                return
            if isinstance(value, dict):
                for key, child in value.items():
                    if key in {"asin", "ASIN"} and isinstance(child, str) and re.fullmatch(r"B0[A-Z0-9]{8}", child.upper()) and child.upper() not in result:
                        result.append(child.upper())
                    elif key not in {"doc", "metadata", "query_context", "input", "parameters"}:
                        visit(child)
                    if len(result) >= limit:
                        break
            elif isinstance(value, list):
                for child in value:
                    visit(child)
                    if len(result) >= limit:
                        break
        visit(data)
        return result

    async def execute_run(self, run_id: str) -> None:
        record = self.read_run(run_id)
        skill = self.by_slug[record["skill_slug"]]
        if skill.get("slug") == ALI1688_IMAGE_MATCH_SLUG:
            await self._execute_ali1688_image_match(run_id, record, skill)
            return
        main_input = detect_main_input(record["input"])
        params = {**site_defaults(str(record["parameters"].get("site", "US"))), **record["parameters"], **main_input}
        raw: Dict[str, Any] = {"input": main_input, "parameters": record["parameters"], "calls": {}, "sources": {}}
        calls = record.get("call_plan") or self.planned_calls(skill, main_input["type"])
        category_workflow = skill.get("slug") == "wenmai-amazon-product-research-standard"
        category_supplements = [item for item in calls if not item.get("required")] if category_workflow else []
        if category_workflow:
            calls = [item for item in calls if item.get("required")]
            calls.append({"id": "category_keywords", "provider": "sorftime", "operation": "category-keywords", "required": False})
        sources: List[Dict[str, Any]] = []
        try:
            self.update_run(run_id, status="running", stage="正在准备官方数据请求", progress=8)
            total = max(1, len(calls))
            self.update_run(run_id, stage=f"正在并行获取 {total} 项官方数据", progress=14)

            async def fetch(planned: Dict[str, Any]) -> tuple[Dict[str, Any], Any]:
                provider_id = planned["provider"]
                operation = planned["operation"]
                selected_transport = self.resolve_transport(provider_id, operation)
                source = {
                    "call_id": planned["id"],
                    "provider": PROVIDERS[provider_id]["name"],
                    "operation": operation,
                    "required": bool(planned.get("required")),
                    "transport": selected_transport or "",
                    "fetched_at": now_iso(),
                    "status": "pending",
                    "error": "",
                }
                if not selected_transport and os.getenv("CROSS_BORDER_MOCK") != "1":
                    source.update(status="missing", error="未配置对应供应商凭证")
                    return source, {"error": source["error"]}
                planned_params = {**params, **(planned.get("arguments") or {})}
                if provider_id == "sellersprite":
                    planned_params.update({key: value for key, value in record["parameters"].items() if key in (planned.get("arguments") or {})})
                call_params = self.normalize_call_params(planned, planned_params)
                try:
                    try:
                        data = await self.call_provider(provider_id, operation, call_params)
                    except Exception as primary_exc:
                        if planned["id"] == "product_detail" and self._is_transient_provider_error(primary_exc):
                            await asyncio.sleep(0.35)
                            try:
                                data = await self.call_provider(provider_id, operation, call_params)
                            except Exception:
                                raise primary_exc
                        else:
                            raise
                    issue = self._payload_data_issue(data)
                    if skill.get("slug") == seller_brief_report.SLUG and operation == "traffic-keyword":
                        keyword_payload = seller_brief_report.payload(data)
                        if not isinstance(keyword_payload, dict) or not keyword_payload.get("items"):
                            issue = "未返回关键词词条；ASIN和分页元信息不算业务结果"
                    source["status"] = "no_result" if issue else "ok"
                    source["error"] = issue
                    if isinstance(data, dict) and data.get("_transport"):
                        source["transport"] = data["_transport"]
                    return source, safe_json(data)
                except Exception as exc:
                    if planned["id"] == "product_detail":
                        try:
                            data = await self._fallback_product_detail(call_params)
                            source.update(
                                provider=PROVIDERS["sellersprite"]["name"],
                                operation="asin-detail",
                                status="no_result" if self._payload_data_issue(data) else "ok",
                                error=self._payload_data_issue(data),
                                fallback_from=f"{PROVIDERS[provider_id]['name']} / {operation}: {str(exc)[:300]}",
                            )
                            if isinstance(data, dict) and data.get("_transport"):
                                source["transport"] = data["_transport"]
                            return source, safe_json(data)
                        except Exception as fallback_exc:
                            source["fallback_error"] = str(fallback_exc)[:300]
                    source.update(status="failed", error=self._provider_error_message(provider_id, exc)[:500])
                    return source, {"error": source["error"]}

            fetched = await asyncio.gather(*(fetch(planned) for planned in calls))
            if skill.get("slug") == seller_brief_report.SLUG:
                initial = {planned["id"]: data for planned, (source, data) in zip(calls, fetched) if source["status"] == "ok"}
                supplements = seller_brief_report.supplemental_calls(initial, main_input["value"])
                self.update_run(run_id, stage="正在核验类目、竞品和供应链线索", progress=45)
                # Bounded batches prevent a single report from flooding the provider.
                for offset in range(0, len(supplements), 3):
                    batch = supplements[offset:offset + 3]
                    fetched.extend(await asyncio.gather(*(fetch(planned) for planned in batch)))
                    calls.extend(batch)
            elif category_workflow:
                category_asins = self._business_asins([data for source, data in fetched if source["status"] == "ok"], 3)
                keyword = ""
                for planned, (source, data) in zip(calls, fetched):
                    if planned["id"] == "category_keywords" and source["status"] == "ok":
                        keyword = next((str(row.get("keyword")) for row in flatten_rows(data) if row.get("keyword")), "")
                for supplement in category_supplements:
                    planned = dict(supplement)
                    if planned["provider"] == "keepa" and category_asins:
                        planned["arguments"] = {"asins": category_asins, "raw": category_asins[0], "value": category_asins[0]}
                    elif planned["operation"] == "asin-competitor" and category_asins:
                        planned["arguments"] = {"asin": category_asins[0], "raw": category_asins[0], "value": category_asins[0]}
                    elif planned["provider"] != "keepa" and keyword:
                        planned["arguments"] = {"raw": keyword, "value": keyword, "keyword": keyword}
                    else:
                        calls.append(planned)
                        fetched.append(({"call_id": planned["id"], "provider": PROVIDERS[planned["provider"]]["name"], "operation": planned["operation"], "required": False, "transport": "", "status": "no_result", "error": "类目结果未返回可用于补充查询的 ASIN 或关键词", "fetched_at": now_iso()}, {}))
                        continue
                    calls.append(planned)
                    fetched.append(await fetch(planned))
            elif main_input["type"] != "asin":
                supplements = [item for item in self.planned_calls(skill) if item["provider"] == "keepa" and item.get("when_input") == "asin"]
                candidate_asins = self._business_asins([data for source, data in fetched if source["status"] == "ok"], 3)
                if supplements and candidate_asins and self.provider_ready("keepa"):
                    planned = {**supplements[0], "arguments": {"asins": candidate_asins, "raw": candidate_asins[0], "value": candidate_asins[0]}}
                    calls.append(planned)
                    fetched.append(await fetch(planned))
            self.update_run(run_id, call_plan=calls)
            for planned, (source, data) in zip(calls, fetched):
                sources.append(source)
                raw["calls"][planned["id"]] = data
                raw["sources"].setdefault(planned["provider"], {})[planned["id"]] = data

            if run_id in self.cancelled:
                raise asyncio.CancelledError()
            required_failed = [item for item in sources if item.get("required") and item["status"] in {"failed", "missing"}]
            if required_failed:
                details = "；".join(f"{item['provider']} {item['operation']}: {item['error']}" for item in required_failed)
                raise RuntimeError(f"核心数据获取失败：{details}")
            if not any(item["status"] in {"ok", "no_result"} for item in sources):
                raise RuntimeError("没有可用数据源，请先完成 API 配置")
            optional_failed = [item for item in sources if not item.get("required") and item["status"] != "ok"]
            coverage = {
                "total_calls": len(sources),
                "successful_calls": sum(item["status"] == "ok" for item in sources),
                "required_calls": sum(bool(item.get("required")) for item in sources),
                "required_successful": sum(bool(item.get("required")) and item["status"] == "ok" for item in sources),
                "supplemental_missing": [item["call_id"] for item in optional_failed],
            }
            quality_status = self._quality_status(sources)
            self.update_run(run_id, stage="正在整理证据并生成报告", progress=76, sources=sources, coverage=coverage, quality_status=quality_status)
            artifacts, summary, result_meta = await self.build_artifacts(run_id, skill, raw, sources, coverage)
            quality_status = result_meta["quality_status"]
            self.update_run(
                run_id,
                status="completed",
                stage=self._quality_stage(quality_status),
                progress=100,
                artifacts=artifacts,
                summary=summary,
                sources=sources,
                coverage=coverage,
                quality_status=quality_status,
                evidence=result_meta["evidence"],
                missing_sections=result_meta["missing_sections"],
                normalized_data=result_meta["normalized_data"],
                enhancement_gaps=result_meta["enhancement_gaps"],
                delivery_gate=result_meta["delivery_gate"],
            )
        except asyncio.CancelledError:
            self.update_run(run_id, status="cancelled", stage="已取消", error="用户已取消任务")
        except Exception as exc:
            self.update_run(
                run_id,
                status="failed",
                stage="执行失败",
                error=str(exc)[:1000],
                sources=sources,
                quality_status="failed",
                enhancement_gaps=self._enhancement_gaps(sources),
            )
        finally:
            self.tasks.pop(run_id, None)
            self.cancelled.discard(run_id)

    async def call_provider(self, provider_id: str, operation: str, params: Dict[str, Any]) -> Any:
        if os.getenv("CROSS_BORDER_MOCK") == "1":
            await asyncio.sleep(0)
            if provider_id == "sellersprite" and operation == "asin-detail":
                asin = params.get("asin") or params.get("value")
                return {
                    "provider": "SellerSprite",
                    "operation": operation,
                    "_transport": "mock",
                    "data": {
                        "asin": asin,
                        "title": "Magnetic Dryer Vent Connector Kit",
                        "brand": "Mock Brand",
                        "asinUrl": f"https://www.amazon.com/dp/{asin}",
                        "imageUrl": "https://example.com/dryer-vent-200.jpg",
                        "zoomImageUrl": "https://example.com/dryer-vent-600.jpg",
                    },
                    "mock": True,
                }
            if provider_id == "sorftime" and operation == "ali1688-product-request":
                product_id = str(params.get("product_id") or params.get("value") or "789542752062")
                return {
                    "provider": "Sorftime",
                    "operation": operation,
                    "_transport": "mock",
                    "data": {
                        "product_id": product_id,
                        "title": "磁性烘干机通风口连接器套件",
                        "photo": f"https://example.com/1688/{product_id}.jpg",
                        "url": f"https://detail.1688.com/offer/{product_id}.html",
                        "price": 12.8,
                        "sales_of_30d": 1200,
                        "repurchase_rate": 28,
                        "service_score": 4.7,
                        "shipping_origin": "广东佛山市",
                    },
                    "mock": True,
                }
            if provider_id == "sorftime" and operation in {"ali1688-product-search-from-image", "ali1688-similar-product"}:
                rows = [
                    {
                        "product_id": "789542752062",
                        "title": "磁性烘干机通风口连接器套件",
                        "photo": "https://example.com/1688/789542752062.jpg",
                        "url": "https://detail.1688.com/offer/789542752062.html",
                        "price": 12.8,
                        "sales_of_30d": 1200,
                        "service_score": 4.7,
                    },
                    {
                        "product_id": "789542752063",
                        "title": "烘干机磁吸排风口快速连接器",
                        "photo": "https://example.com/1688/789542752063.jpg",
                        "url": "https://detail.1688.com/offer/789542752063.html",
                        "price": 15.5,
                        "sales_of_30d": 800,
                        "service_score": 4.5,
                    },
                ]
                return {"provider": "Sorftime", "operation": operation, "_transport": "mock", "data": rows, "mock": True}
            if provider_id == "sorftime" and operation == "product-trend":
                metric = str(params.get("product_trend_type") or "SalesVolume")
                if metric == "BsrRank":
                    data = [{
                        "node_id": 3109897011,
                        "name": "Screen Protector Foils",
                        "rank": [
                            {"date": "2026-03-01", "value": -1},
                            {"date": "2026-03-20", "value": 7},
                            {"date": "2026-03-31", "value": 5},
                            {"date": "2026-04-30", "value": 4},
                            {"date": "2026-05-31", "value": 2},
                            {"date": "2026-06-30", "value": 3},
                            {"date": "2026-07-31", "value": 1},
                            {"date": "2026-08-20", "value": 2},
                        ],
                    }]
                else:
                    sample = {
                        "SalesVolume": ["2026年03月=1000", "2026年04月=1800", "2026年05月=2500"],
                        "SalesAmount": ["2026年03月=39990", "2026年04月=71982", "2026年05月=99975"],
                        "Price": ["2026年03月=39.99", "2026年04月=39.99", "2026年05月=39.99"],
                        "Rank": ["2026年03月=7", "2026年04月=4", "2026年05月=2"],
                    }
                    data = sample.get(metric, ["2026年03月=1"])
                return {"provider": "Sorftime", "operation": operation, "_transport": "mock", "data": data, "mock": True}
            if operation in {"product-detail", "asin-detail"}:
                return {"provider": PROVIDERS[provider_id]["name"], "operation": operation, "_transport": "mock", "data": {"asin": params.get("asin") or params.get("value"), "title": "Mock Product", "brand": "Mock Brand", "price": 39.99}, "mock": True}
            if provider_id == "keepa":
                return {"provider": "Keepa", "operation": operation, "_transport": "mock", "data": {"products": [{"asin": params.get("asin") or params.get("value"), "title": "Mock Product", "domainId": 1, "csv": [[8000000, 3999, 8001000, 3899]], "stats": {"current": [3899]}}]}, "mock": True}
            return {
                "provider": PROVIDERS[provider_id]["name"],
                "operation": operation,
                "_transport": "mock",
                "items": [
                    {"rank": 1, "keyword": params.get("value"), "marketplace": params.get("marketplace"), "score": 92},
                    {"rank": 2, "keyword": f"{params.get('value')} market", "marketplace": params.get("marketplace"), "score": 87},
                ],
                "mock": True,
            }
        transport = self.resolve_transport(provider_id, operation)
        if not transport:
            raise RuntimeError(f"{PROVIDERS[provider_id]['name']} 未配置可用的 MCP 或 API")
        if transport == "mcp":
            try:
                data = await self.call_mcp_provider(provider_id, operation, params)
                self._raise_for_provider_payload(data)
                return self.with_transport(data, "mcp")
            except MCPUnavailableError:
                if self.provider_transport(provider_id) != "auto" or not self.api_configured(provider_id):
                    raise
                data = await self.call_api_provider(provider_id, operation, params)
                self._raise_for_provider_payload(data)
                return self.with_transport(data, "api-fallback")
        data = await self.call_api_provider(provider_id, operation, params)
        self._raise_for_provider_payload(data)
        return self.with_transport(data, "api")

    @staticmethod
    def _raise_for_provider_payload(data: Any) -> None:
        if not isinstance(data, dict):
            return
        code = str(data.get("code") or data.get("error_code") or "").strip()
        message = str(data.get("message") or data.get("msg") or data.get("error") or "").strip()
        code_lower = code.lower()
        message_lower = message.lower()
        code_failed = any(token in code_lower for token in ("error", "unauthorized", "forbidden", "invalid", "secret_unauthorized"))
        message_failed = any(token in message_lower for token in ("unauthorized", "forbidden", "invalid secret", "未授权", "鉴权失败", "密钥无效"))
        explicit_failed = data.get("success") is False or data.get("ok") is False
        if code_failed or message_failed or explicit_failed:
            detail = message or code or "供应商返回业务错误"
            raise RuntimeError(f"供应商业务错误：{detail}")

    def with_transport(self, data: Any, transport: str) -> Dict[str, Any]:
        if isinstance(data, dict):
            result = dict(data)
            result["_transport"] = transport
            return result
        return {"_transport": transport, "data": data}

    async def call_api_provider(self, provider_id: str, operation: str, params: Dict[str, Any]) -> Any:
        if provider_id == "sorftime":
            return await self.call_sorftime(operation, params)
        if provider_id == "sellersprite":
            return await self.call_sellersprite(operation, params)
        if provider_id == "onebound":
            return await self.call_onebound(operation, params)
        if provider_id == "keepa":
            return await self.call_keepa(operation, params)
        raise RuntimeError(f"{PROVIDERS[provider_id]['name']} 没有可用的 API 通道")

    async def request_json(self, method: str, url: str, **kwargs: Any) -> Any:
        timeout = httpx.Timeout(45.0, connect=15.0)
        last_error: Optional[Exception] = None
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            for attempt in range(3):
                try:
                    response = await client.request(method, url, **kwargs)
                    if response.status_code == 429 and attempt < 2:
                        await asyncio.sleep(0.8 * (attempt + 1))
                        continue
                    response.raise_for_status()
                    return response.json()
                except (httpx.TimeoutException, httpx.NetworkError) as exc:
                    last_error = exc
                    if attempt < 2:
                        await asyncio.sleep(0.5 * (attempt + 1))
                        continue
                    raise RuntimeError("供应商网络请求超时") from exc
                except httpx.HTTPStatusError as exc:
                    text = exc.response.text[:300]
                    raise RuntimeError(f"供应商返回 HTTP {exc.response.status_code}: {text}") from exc
        raise RuntimeError(str(last_error or "供应商请求失败"))

    async def call_sorftime(self, operation: str, params: Dict[str, Any]) -> Any:
        config = self.provider_config("sorftime")
        base = config["base_url"].rstrip("/")
        return await self.request_json("POST", f"{base}/{operation}", headers={"Account-SK": config["account_sk"], "Content-Type": "application/json"}, json=params)

    async def call_sellersprite(self, operation: str, params: Dict[str, Any]) -> Any:
        config = self.provider_config("sellersprite")
        headers = {"secret-key": config["secret_key"], "Content-Type": "application/json"}
        if operation == "asin-detail":
            asin = params.get("asin") or params.get("value")
            marketplace = params.get("marketplace") or params.get("amz_site") or params.get("site") or "US"
            return await self.request_json("GET", f"https://api.sellersprite.com/v1/asin/{marketplace}/{asin}", headers=headers)
        path = SELLERSPRITE_PATHS.get(operation, f"/v1/{operation.replace('-', '/')}")
        return await self.request_json("POST", f"https://api.sellersprite.com{path}", headers=headers, json=params)

    async def call_onebound(self, operation: str, params: Dict[str, Any]) -> Any:
        config = self.provider_config("onebound")
        platform, api_name = operation.split("-", 1)
        api_name = api_name.replace("-", "_")
        query = {**params, "key": config["key"], "secret": config["secret"]}
        return await self.request_json("GET", f"https://api-gw.onebound.cn/{platform}/{api_name}/", params=query)

    def mcp_connection(self, provider_id: str) -> tuple[str, Dict[str, str]]:
        config = self.provider_config(provider_id)
        url = config.get("mcp_url", "").strip()
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
        }
        if provider_id == "sorftime":
            separator = "&" if "?" in url else "?"
            url = f"{url}{separator}key={urllib.parse.quote(config['mcp_key'], safe='')}"
        elif provider_id == "sellersprite":
            headers["secret-key"] = config["mcp_secret_key"]
        elif provider_id == "sif":
            headers["Authorization"] = f"Bearer {config['api_key']}"
            headers["X-API-Key"] = config["api_key"]
        elif provider_id == "keepa":
            if urllib.parse.urlparse(url).hostname == "mcp.keepamore.com":
                headers["X-API-Key"] = config["api_key"]
            else:
                headers["Authorization"] = f"Bearer {config['api_key']}"
        if not url:
            raise MCPUnavailableError("MCP 地址未配置")
        return url, headers

    @staticmethod
    def parse_mcp_response(response: httpx.Response) -> Dict[str, Any]:
        if "text/event-stream" not in response.headers.get("content-type", ""):
            value = response.json()
            return value if isinstance(value, dict) else {"result": value}
        events: List[Dict[str, Any]] = []
        for line in response.text.splitlines():
            if not line.startswith("data:"):
                continue
            try:
                value = json.loads(line[5:].strip())
            except json.JSONDecodeError:
                continue
            if isinstance(value, dict):
                events.append(value)
        if not events:
            raise MCPUnavailableError("MCP 返回了无法解析的事件流")
        return events[-1]

    @staticmethod
    def unwrap_mcp_result(payload: Dict[str, Any]) -> Any:
        if payload.get("error"):
            error = payload["error"]
            message = error.get("message") if isinstance(error, dict) else str(error)
            raise MCPUnavailableError(f"MCP 调用失败：{message}")
        result = payload.get("result", payload)
        if isinstance(result, dict) and result.get("isError"):
            details = []
            for item in result.get("content") or []:
                if isinstance(item, dict) and isinstance(item.get("text"), str) and item["text"].strip():
                    details.append(item["text"].strip())
            message = "；".join(details)[:500] if details else "供应商未返回错误详情"
            raise MCPUnavailableError(f"MCP 工具返回错误：{message}")
        if not isinstance(result, dict) or "content" not in result:
            return result
        content = result.get("content") or []
        parsed: List[Any] = []
        for item in content:
            if not isinstance(item, dict):
                parsed.append(item)
                continue
            text = item.get("text")
            if item.get("type") == "text" and isinstance(text, str):
                try:
                    parsed.append(json.loads(text))
                except json.JSONDecodeError:
                    parsed.append(text)
            else:
                parsed.append(item)
        if len(parsed) == 1:
            return parsed[0]
        return {"content": parsed, **({"structuredContent": result["structuredContent"]} if result.get("structuredContent") else {})}

    async def mcp_request(self, provider_id: str, method: str, params: Dict[str, Any]) -> Any:
        if method == "tools/call":
            await self._wait_mcp_rate_limit(provider_id)
        url, headers = self.mcp_connection(provider_id)
        timeout = httpx.Timeout(45.0, connect=15.0)
        try:
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
                initialize = {
                    "jsonrpc": "2.0",
                    "id": str(uuid.uuid4()),
                    "method": "initialize",
                    "params": {"protocolVersion": MCP_PROTOCOL_VERSION, "capabilities": {}, "clientInfo": {"name": "890-cross-border", "version": "1.1"}},
                }
                init_response = await client.post(url, headers=headers, json=initialize)
                init_response.raise_for_status()
                init_payload = self.parse_mcp_response(init_response)
                self.unwrap_mcp_result(init_payload)
                session_id = init_response.headers.get("mcp-session-id")
                if session_id:
                    headers["Mcp-Session-Id"] = session_id
                initialized = {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}}
                initialized_response = await client.post(url, headers=headers, json=initialized)
                if initialized_response.status_code >= 400 and initialized_response.status_code not in {404, 405}:
                    initialized_response.raise_for_status()
                payload = {"jsonrpc": "2.0", "id": str(uuid.uuid4()), "method": method, "params": params}
                response = await client.post(url, headers=headers, json=payload)
                response.raise_for_status()
                return self.unwrap_mcp_result(self.parse_mcp_response(response))
        except MCPUnavailableError:
            raise
        except (httpx.TimeoutException, httpx.NetworkError) as exc:
            raise MCPUnavailableError("MCP 网络连接超时") from exc
        except httpx.HTTPStatusError as exc:
            detail = exc.response.text[:300]
            raise MCPUnavailableError(f"MCP 返回 HTTP {exc.response.status_code}: {detail}") from exc
        except (json.JSONDecodeError, ValueError) as exc:
            raise MCPUnavailableError("MCP 返回格式无效") from exc

    async def _wait_mcp_rate_limit(self, provider_id: str) -> None:
        queue = self.mcp_call_times[provider_id]
        async with self.mcp_rate_locks[provider_id]:
            while True:
                now = time.monotonic()
                while queue and now - queue[0] >= MCP_RATE_WINDOW_SECONDS:
                    queue.popleft()
                if len(queue) < MCP_RATE_LIMIT:
                    queue.append(now)
                    return
                await asyncio.sleep(max(0.05, MCP_RATE_WINDOW_SECONDS - (now - queue[0]) + 0.05))

    async def refresh_mcp_tools(self, provider_id: str) -> List[str]:
        if not self.mcp_configured(provider_id):
            raise MCPUnavailableError("MCP 配置不完整")
        try:
            result = await self.mcp_request(provider_id, "tools/list", {})
            tools = result.get("tools", []) if isinstance(result, dict) else []
            names = sorted({str(item.get("name")) for item in tools if isinstance(item, dict) and item.get("name")})
            if not names:
                raise MCPUnavailableError("MCP 未返回工具列表")
            self.mcp_tools[provider_id] = set(names)
            self.mcp_tool_schemas[provider_id] = {
                str(item["name"]): item.get("inputSchema", {})
                for item in tools
                if isinstance(item, dict) and item.get("name")
            }
            self.mcp_errors.pop(provider_id, None)
            self.mcp_checked_at[provider_id] = now_iso()
            return names
        except Exception as exc:
            self.mcp_tools.pop(provider_id, None)
            self.mcp_tool_schemas.pop(provider_id, None)
            self.mcp_errors[provider_id] = str(exc)[:500]
            self.mcp_checked_at[provider_id] = now_iso()
            raise

    async def ensure_mcp_discovery(self) -> None:
        """Discover configured MCP tools once so configured is not confused with covered."""
        tasks: List[asyncio.Task[Any]] = []
        for provider_id in ACTIVE_PROVIDER_IDS:
            if not self.mcp_configured(provider_id) or provider_id in self.mcp_tools or provider_id in self.mcp_errors:
                continue
            task = self.mcp_discovery_tasks.get(provider_id)
            if not task or task.done():
                task = asyncio.create_task(self.refresh_mcp_tools(provider_id))
                self.mcp_discovery_tasks[provider_id] = task
            tasks.append(task)
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def call_mcp_provider(self, provider_id: str, operation: str, params: Dict[str, Any]) -> Any:
        if provider_id not in self.mcp_tools:
            await self.refresh_mcp_tools(provider_id)
        tool_name = self.expected_mcp_tool(provider_id, operation)
        if tool_name not in self.mcp_tools.get(provider_id, set()):
            raise MCPUnavailableError(f"MCP 未覆盖工具：{tool_name}")
        arguments = self.mcp_arguments(provider_id, operation, params)
        return await self.mcp_request(provider_id, "tools/call", {"name": tool_name, "arguments": arguments})

    async def call_sif(self, operation: str, params: Dict[str, Any]) -> Any:
        return await self.call_mcp_provider("sif", operation, params)

    async def call_keepa(self, operation: str, params: Dict[str, Any]) -> Any:
        config = self.provider_config("keepa")
        query: Dict[str, Any] = {"key": config["api_key"], "domain": params.get("domain", 1)}
        if operation == "keepa-product-search":
            query["term"] = params.get("term") or params.get("keyword") or params.get("value")
            path = "search"
        else:
            query["asin"] = params.get("asin") or params.get("value")
            query["stats"] = params.get("stats", 90)
            query["history"] = int(bool(params.get("history", operation == "get-keepa-product-history")))
            if params.get("rating") is not None:
                query["rating"] = int(bool(params["rating"]))
            if params.get("offers") is not None:
                query["offers"] = params["offers"]
            path = "product"
        return await self.request_json("GET", f"https://api.keepa.com/{path}", params=query)

    @staticmethod
    def _call_payload(value: Any) -> Any:
        if isinstance(value, dict) and "data" in value:
            return value["data"]
        return value

    @staticmethod
    def _monthly_points(value: Any) -> List[Dict[str, Any]]:
        payload = CrossBorderRuntime._call_payload(value)
        items = payload if isinstance(payload, list) else [payload]
        points: List[Dict[str, Any]] = []
        for index, item in enumerate(items):
            text = str(item or "").strip()
            match = re.fullmatch(r"(\d{4})年(\d{1,2})月\s*=\s*[$￥€£]?\s*(-?[\d,.]+)", text)
            if not match:
                continue
            try:
                numeric = float(match.group(3).replace(",", ""))
            except ValueError:
                continue
            points.append({"period": f"{match.group(1)}-{int(match.group(2)):02d}", "value": numeric, "raw_index": index})
        return points

    @staticmethod
    def _scalar_items(value: Any, prefix: str = "", limit: int = 120) -> List[tuple[str, Any, str]]:
        payload = CrossBorderRuntime._call_payload(value)
        if isinstance(payload, list) and len(payload) == 1:
            payload = payload[0]
        items: List[tuple[str, Any, str]] = []

        def visit(current: Any, path: str) -> None:
            if len(items) >= limit:
                return
            if isinstance(current, dict):
                for key, child in current.items():
                    if str(key).startswith("_") or key in {"doc", "rank", "csv", "offers", "history"}:
                        continue
                    visit(child, f"{path}.{key}" if path else str(key))
            elif isinstance(current, list):
                return
            elif current not in (None, "", [], {}):
                items.append((path, safe_json(current), f"{prefix}.{path}" if prefix else path))

        visit(payload, "")
        return items

    def _normalize_trend_data(self, raw: Dict[str, Any], sources: List[Dict[str, Any]]) -> Dict[str, Any]:
        calls = raw.get("calls", {})
        source_by_call = {item["call_id"]: item for item in sources}
        metric_specs = {
            "sales_volume": ("sales_volume", "件/月"),
            "sales_amount": ("sales_amount", "USD/月"),
            "price": ("price", "USD"),
            "rank": ("sales_rank", "名次"),
        }
        normalized: Dict[str, Any] = {
            "metrics": {},
            "product_detail": {},
            "keepa_summary": {},
            "conflicts": [],
            "excluded_values": [],
        }
        volume_by_period: Dict[str, float] = {}
        for call_id, (metric, unit) in metric_specs.items():
            if source_by_call.get(call_id, {}).get("status") != "ok":
                continue
            accepted: List[Dict[str, Any]] = []
            for point in self._monthly_points(calls.get(call_id)):
                value = point["value"]
                reason = ""
                if metric in {"price", "sales_rank"} and value <= 0:
                    reason = "非正数不能作为有效价格或排名"
                elif metric in {"sales_volume", "sales_amount"} and value < 0:
                    reason = "负数不能作为有效销量或销售额"
                elif metric == "sales_amount" and value == 0 and volume_by_period.get(point["period"], 0) > 0:
                    reason = "同期销量大于零但销售额为零，口径冲突"
                if reason:
                    normalized["excluded_values"].append({"call_id": call_id, "metric": metric, "period": point["period"], "value": value, "reason": reason})
                    if "冲突" in reason:
                        normalized["conflicts"].append({"metric": metric, "period": point["period"], "value": value, "reason": reason})
                    continue
                accepted.append({**point, "unit": unit, "raw_path": f"calls.{call_id}.data[{point['raw_index']}]"})
                if metric == "sales_volume":
                    volume_by_period[point["period"]] = value
            normalized["metrics"][metric] = accepted

        bsr_source = source_by_call.get("bsr_rank", {})
        if bsr_source.get("status") == "ok":
            payload = self._call_payload(calls.get("bsr_rank"))
            nodes = payload if isinstance(payload, list) else [payload]
            monthly: Dict[str, List[tuple[str, float, int]]] = {}
            category_name = ""
            node_id = ""
            for node_index, node in enumerate(nodes):
                if not isinstance(node, dict):
                    continue
                category_name = str(node.get("name") or category_name)
                node_id = str(node.get("node_id") or node_id)
                for point_index, point in enumerate(node.get("rank") or []):
                    if not isinstance(point, dict):
                        continue
                    date_text = str(point.get("date") or "")
                    try:
                        parsed_date = dt.date.fromisoformat(date_text)
                        numeric = float(point.get("value"))
                    except (TypeError, ValueError):
                        continue
                    if numeric <= 0:
                        normalized["excluded_values"].append({"call_id": "bsr_rank", "metric": "bsr_rank", "period": date_text, "value": point.get("value"), "reason": "排名缺失哨兵或非正数"})
                        continue
                    monthly.setdefault(parsed_date.strftime("%Y-%m"), []).append((date_text, numeric, point_index))
            summaries: List[Dict[str, Any]] = []
            for period, points in sorted(monthly.items()):
                points.sort(key=lambda item: item[0])
                values = [item[1] for item in points]
                summaries.append({
                    "period": period,
                    "value": points[-1][1],
                    "latest_date": points[-1][0],
                    "best": min(values),
                    "worst": max(values),
                    "median": statistics.median(values),
                    "valid_days": len(values),
                    "category_name": category_name,
                    "node_id": node_id,
                    "unit": "名次",
                    "raw_path": f"calls.bsr_rank.data[*].rank[{points[-1][2]}]",
                })
            normalized["metrics"]["bsr_rank"] = summaries

        if source_by_call.get("product_detail", {}).get("status") == "ok":
            normalized["product_detail"] = {
                path: {"value": value, "raw_path": raw_path}
                for path, value, raw_path in self._scalar_items(calls.get("product_detail"), "calls.product_detail")
            }
        if source_by_call.get("keepa_history", {}).get("status") == "ok":
            normalized["keepa_summary"] = {
                path: {"value": value, "raw_path": raw_path}
                for path, value, raw_path in self._scalar_items(calls.get("keepa_history"), "calls.keepa_history")
            }
            normalized["keepa_history_evidence"] = keepa_product_rows(calls.get("keepa_history"))
        return normalized

    @staticmethod
    def _trend_rows(normalized: Dict[str, Any], sources: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        source_by_call = {item["call_id"]: item for item in sources}
        call_by_metric = {"sales_volume": "sales_volume", "sales_amount": "sales_amount", "price": "price", "sales_rank": "rank", "bsr_rank": "bsr_rank"}
        rows: List[Dict[str, Any]] = []
        for metric, points in normalized.get("metrics", {}).items():
            call_id = call_by_metric.get(metric, metric)
            source = source_by_call.get(call_id, {})
            for point in points:
                rows.append({"call_id": call_id, "source": source.get("provider", ""), "operation": source.get("operation", ""), "metric": metric, **point})
        for group, call_id in (("product_detail", "product_detail"), ("keepa_summary", "keepa_history")):
            source = source_by_call.get(call_id, {})
            for field, item in normalized.get(group, {}).items():
                rows.append({
                    "call_id": call_id,
                    "source": source.get("provider", ""),
                    "operation": source.get("operation", ""),
                    "metric": f"{group}.{field}",
                    "period": "",
                    "value": item.get("value"),
                    "unit": "",
                    "raw_path": item.get("raw_path", ""),
                })
        source = source_by_call.get("keepa_history", {})
        for item in normalized.get("keepa_history_evidence", []):
            for field, value in item.items():
                if field in {"raw_path", "说明", "单位"}:
                    continue
                rows.append({"call_id": "keepa_history", "source": source.get("provider", "Keepa"),
                             "operation": source.get("operation", "get-keepa-product-history"),
                             "metric": f"Keepa.{item.get('指标', '商品')}.{field}", "value": value,
                             "period": item.get("最新有效时间", ""), "unit": item.get("单位", ""),
                             "raw_path": item.get("raw_path", "")})
        return rows

    @staticmethod
    def _evidence_from_normalized_rows(rows: List[Dict[str, Any]], limit: int = 600) -> List[Dict[str, Any]]:
        evidence: List[Dict[str, Any]] = []
        for row_index, row in enumerate(rows[:limit], start=1):
            item = {
                "id": f"E{row_index:04d}",
                "call_id": row.get("call_id", ""),
                "source": row.get("source", ""),
                "operation": row.get("operation", ""),
                "row": row_index,
                "field": row.get("metric", "value"),
                "metric": row.get("metric", "value"),
                "period": row.get("period", ""),
                "value": safe_json(row.get("value")),
                "unit": row.get("unit", ""),
                "raw_path": row.get("raw_path", ""),
                "validity": "valid",
            }
            for key in ("latest_date", "best", "worst", "median", "valid_days", "category_name", "node_id"):
                if key in row:
                    item[key] = safe_json(row[key])
            evidence.append(item)
        return evidence

    @staticmethod
    def _evidence_from_rows(rows: List[Dict[str, Any]], limit: int = 600) -> List[Dict[str, Any]]:
        evidence: List[Dict[str, Any]] = []
        metadata = {"call_id", "source", "operation"}
        call_ids = {row.get("call_id", "") for row in rows}
        per_call_limit = max(1, limit // max(1, len(call_ids)))
        call_counts: Dict[str, int] = {}
        for row_index, row in enumerate(rows, start=1):
            call_id = row.get("call_id", "")
            for field, value in row.items():
                if call_counts.get(call_id, 0) >= per_call_limit:
                    break
                if field in metadata or value in (None, "", [], {}):
                    continue
                if isinstance(value, str) and len(value) > 500 and value.lstrip().startswith(("[", "{")):
                    continue
                evidence.append(
                    {
                        "id": f"E{len(evidence) + 1:04d}",
                        "call_id": row.get("call_id", ""),
                        "source": row.get("source", ""),
                        "operation": row.get("operation", ""),
                        "row": row_index,
                        "field": field,
                        "value": safe_json(value),
                    }
                )
                call_counts[call_id] = call_counts.get(call_id, 0) + 1
                if len(evidence) >= limit:
                    return evidence
        return evidence

    @staticmethod
    def _trend_series(evidence: List[Dict[str, Any]], call_ids: set[str], metrics: Optional[set[str]] = None) -> List[tuple[str, float, str]]:
        series: List[tuple[str, float, str]] = []
        for item in evidence:
            if item["call_id"] not in call_ids:
                continue
            if metrics and item.get("metric") not in metrics:
                continue
            try:
                numeric = float(item["value"])
            except (TypeError, ValueError):
                continue
            period = str(item.get("period") or "").strip()
            if not period:
                text = str(item["value"])
                match = re.search(r"(.+?)\s*=\s*[$￥€£]?\s*([\d,.]+)", text)
                if not match:
                    continue
                period = match.group(1).strip()
            series.append((period, numeric, item["id"]))
        return sorted(series, key=lambda item: item[0])

    @staticmethod
    def _evidence_display(item: Dict[str, Any]) -> str:
        value = item.get("value", "")
        unit = str(item.get("unit") or "")
        period = str(item.get("period") or "")
        if item.get("metric") == "bsr_rank":
            return f"{period}：最新{value:g}，最好{item.get('best'):g}，最差{item.get('worst'):g}，有效{item.get('valid_days')}天"
        prefix = f"{period}：" if period else ""
        if isinstance(value, float) and value.is_integer():
            value = int(value)
        return f"{prefix}{value}{(' ' + unit) if unit else ''}"

    @staticmethod
    def _report_context(
        skill: Dict[str, Any],
        raw: Dict[str, Any],
        normalized_data: Dict[str, Any],
        sources: List[Dict[str, Any]],
        evidence: List[Dict[str, Any]],
        generated_at: str,
        quality_status: str,
    ) -> Dict[str, Any]:
        input_data = raw.get("input") or {}
        parameters = raw.get("parameters") or {}
        input_type = str(input_data.get("type") or "input")
        input_labels = {"asin": "ASIN", "keyword": "关键词", "url": "链接", "product_id": "商品 ID", "input": "输入"}
        context = {
            "input_label": input_labels.get(input_type, "输入"),
            "input_value": str(input_data.get("value") or input_data.get("raw") or "").strip(),
            "site": str(parameters.get("site") or parameters.get("amz_site") or parameters.get("marketplace") or "").strip(),
            "generated_at": generated_at,
            "quality_status": quality_status,
            "source_total": len(sources),
            "source_successful": sum(item.get("status") == "ok" for item in sources),
            "evidence_count": len(evidence),
            "providers": list(dict.fromkeys(str(item.get("provider") or "") for item in sources if item.get("status") == "ok" and item.get("provider"))),
        }
        details = normalized_data.get("product_detail") or {}

        def detail_value(names: set[str]) -> str:
            for path, item in details.items():
                normalized_path = str(path).lower().replace("-", "_")
                leaf = normalized_path.rsplit(".", 1)[-1].rsplit("[", 1)[0]
                if leaf not in names:
                    continue
                value = item.get("value") if isinstance(item, dict) else item
                if isinstance(value, (str, int, float)) and str(value).strip():
                    return str(value).strip()
            return ""

        def evidence_value(names: set[str]) -> str:
            for item in evidence:
                field = str(item.get("field") or "").lower().replace("-", "_")
                leaf = field.rsplit(".", 1)[-1].rsplit("[", 1)[0]
                if leaf not in names:
                    continue
                value = item.get("value")
                if isinstance(value, (str, int, float)) and str(value).strip():
                    return str(value).strip()
            return ""

        context["brand"] = detail_value({"brand", "brand_name"}) or evidence_value({"brand", "brand_name"})
        context["product_name"] = detail_value({"title", "product_title", "product_name", "item_name"}) or evidence_value({"title", "product_title", "product_name", "item_name"})
        return context

    @staticmethod
    def _format_metric_value(value: Any, metric: str, unit: str = "") -> str:
        try:
            numeric = float(value)
        except (TypeError, ValueError):
            return str(value)
        if metric in {"price", "sales_amount"} or unit == "USD":
            return f"${numeric:,.2f}"
        if numeric.is_integer():
            return f"{int(numeric):,}"
        return f"{numeric:,.2f}".rstrip("0").rstrip(".")

    @classmethod
    def _trend_presentation(
        cls,
        normalized_data: Dict[str, Any],
        sources: List[Dict[str, Any]],
        analysis: Dict[str, Any],
    ) -> Dict[str, Any]:
        metrics = normalized_data.get("metrics") or {}
        tables: Dict[str, Dict[str, Any]] = {}

        def points_by_period(metric: str) -> Dict[str, Dict[str, Any]]:
            return {str(item.get("period") or ""): item for item in metrics.get(metric, []) if item.get("period")}

        volume = points_by_period("sales_volume")
        amount = points_by_period("sales_amount")
        sales_periods = sorted(set(volume) | set(amount))
        if sales_periods:
            rows = []
            for period in sales_periods:
                rows.append([
                    period,
                    cls._format_metric_value(volume[period]["value"], "sales_volume", volume[period].get("unit", "")) if period in volume else "—",
                    cls._format_metric_value(amount[period]["value"], "sales_amount", amount[period].get("unit", "")) if period in amount else "—",
                ])
            tables["销量趋势"] = {"columns": ["时间", "预估月销量", "预估销售额"], "rows": rows}

        sales_rank = points_by_period("sales_rank")
        bsr_rank = points_by_period("bsr_rank")
        rank_periods = sorted(set(sales_rank) | set(bsr_rank))
        if rank_periods:
            rows = []
            for period in rank_periods:
                bsr = bsr_rank.get(period)
                bsr_value = "—"
                if bsr:
                    bsr_value = f"最新 {cls._format_metric_value(bsr['value'], 'bsr_rank')}；最好 {cls._format_metric_value(bsr.get('best'), 'bsr_rank')}；最差 {cls._format_metric_value(bsr.get('worst'), 'bsr_rank')}"
                rows.append([
                    period,
                    cls._format_metric_value(sales_rank[period]["value"], "sales_rank") if period in sales_rank else "—",
                    bsr_value,
                ])
            tables["排名趋势"] = {"columns": ["时间", "销量排名", "细分类目 BSR"], "rows": rows}

        price = points_by_period("price")
        if price:
            tables["价格趋势"] = {
                "columns": ["时间", "平均价格"],
                "rows": [[period, cls._format_metric_value(item["value"], "price", item.get("unit", ""))] for period, item in sorted(price.items())],
            }

        source_by_call = {item.get("call_id"): item for item in sources}

        def confidence(call_ids: set[str], point_count: int) -> str:
            configured = [source_by_call.get(call_id, {}) for call_id in call_ids]
            successful = sum(item.get("status") == "ok" for item in configured)
            if successful == len(call_ids) and point_count >= 3:
                return "高"
            if successful and point_count:
                return "中"
            return "低"

        def change_assessment(points: List[Dict[str, Any]], smaller_is_better: bool = False) -> str:
            if not points:
                return "数据不足"
            values = [float(item["value"]) for item in points]
            first, latest = values[0], values[-1]
            if latest == 0 and any(value > 0 for value in values[:-1]):
                return "近期回落至0，需核查供货或数据连续性"
            if first == 0:
                return f"由0起量至{cls._format_metric_value(latest, 'sales_volume')}"
            ratio = latest / first
            if smaller_is_better:
                ratio = first / latest if latest else 0
            if ratio >= 1.15:
                return "排名改善" if smaller_is_better else "总体上升"
            if ratio <= 0.85:
                return "排名回落" if smaller_is_better else "总体回落"
            return "整体稳定"

        volume_points = metrics.get("sales_volume", [])
        rank_points = metrics.get("bsr_rank", []) or metrics.get("sales_rank", [])
        price_points = metrics.get("price", [])
        if price_points:
            values = [float(item["value"]) for item in price_points]
            spread = (max(values) - min(values)) / min(values) if min(values) else 0
            price_assessment = "价格高度稳定" if spread <= 0.01 else ("价格小幅波动" if spread <= 0.1 else "价格波动明显")
        else:
            price_assessment = "数据不足"
        supply_points = len(normalized_data.get("product_detail") or {}) + len(normalized_data.get("keepa_summary") or {})
        lifecycle_section = next((item for item in analysis.get("sections", []) if item.get("title") == "生命周期判断"), {})
        lifecycle_text = next(iter(lifecycle_section.get("paragraphs") or []), "数据不足")
        lifecycle_text = lifecycle_text.split("。", 1)[0].strip() or "数据不足"
        if len(lifecycle_text) > 88:
            lifecycle_text = lifecycle_text[:88].rstrip("，；、 ") + "…"
        assessment_rows = [
            ["销量趋势", change_assessment(volume_points), confidence({"sales_volume"}, len(volume_points))],
            ["类目排名", change_assessment(rank_points, True), confidence({"bsr_rank"} if metrics.get("bsr_rank") else {"rank"}, len(rank_points))],
            ["价格稳定性", price_assessment, confidence({"price"}, len(price_points))],
            ["供货稳定性", "已获得供货或报价数据，可结合明细判断" if supply_points else "数据不足，暂不作供货判断", confidence({"product_detail", "keepa_history"}, supply_points)],
            ["生命周期", lifecycle_text, confidence({"sales_volume", "price", "bsr_rank"}, len(volume_points) + len(price_points) + len(rank_points))],
        ]
        monitoring_items = []
        if volume_points:
            monitoring_items.append("月销量是否延续当前变化方向，并观察异常归零或突增是否持续。")
        if rank_points:
            monitoring_items.append("细分类目排名能否保持当前区间，重点观察连续下滑。")
        if price_points:
            monitoring_items.append("价格是否继续保持稳定，以及价格变化是否与销量同步。")
        if supply_points:
            monitoring_items.append("报价数量、库存和缺货状态是否出现变化。")
        else:
            monitoring_items.append("继续补充供货与报价数据，在证据恢复前不作库存稳定性结论。")

        section_notes: Dict[str, str] = {}
        section_call_ids = {
            "销量趋势": {"sales_volume", "sales_amount"},
            "排名趋势": {"rank", "bsr_rank"},
            "价格趋势": {"price"},
            "供货与报价": {"product_detail", "keepa_history"},
        }
        for title, call_ids in section_call_ids.items():
            unavailable = [source_by_call.get(call_id, {}) for call_id in call_ids if source_by_call.get(call_id, {}).get("status") != "ok"]
            if unavailable:
                labels = "、".join(str(item.get("operation") or item.get("call_id") or "相关数据") for item in unavailable)
                section_notes[title] = f"数据限制：{labels}未成功获取，本节仅依据现有证据展示。"
        return {
            "tables": tables,
            "assessment_rows": assessment_rows,
            "monitoring_items": monitoring_items,
            "section_notes": section_notes,
        }

    @classmethod
    def _enrich_analysis(
        cls,
        skill: Dict[str, Any],
        spec: Dict[str, Any],
        raw: Dict[str, Any],
        normalized_data: Dict[str, Any],
        sources: List[Dict[str, Any]],
        evidence: List[Dict[str, Any]],
        generated_at: str,
        quality_status: str,
        analysis: Dict[str, Any],
    ) -> Dict[str, Any]:
        enriched = dict(analysis)
        enriched["context"] = cls._report_context(skill, raw, normalized_data, sources, evidence, generated_at, quality_status)
        enriched.setdefault("tables", {})
        enriched.setdefault("assessment_rows", [])
        enriched.setdefault("monitoring_items", [])
        enriched.setdefault("section_notes", {})
        if spec.get("report_profile") == "trend":
            enriched.update(cls._trend_presentation(normalized_data, sources, enriched))
        return enriched

    def _fallback_analysis(self, skill: Dict[str, Any], spec: Dict[str, Any], evidence: List[Dict[str, Any]], sources: List[Dict[str, Any]]) -> Dict[str, Any]:
        successful = [item for item in sources if item["status"] == "ok"]
        failed = [item for item in sources if item["status"] == "failed"]
        unconfigured = [item for item in sources if item["status"] == "missing"]
        source_names = "、".join(dict.fromkeys(item["provider"] for item in successful)) or "无"
        summary = f"已完成{skill['title']}，取得{len(evidence)}条可追溯证据，数据来源：{source_names}。"
        if failed:
            summary += " 已配置数据源中存在调用失败，报告已按可用证据降级，未使用模型补造。"
        elif unconfigured:
            summary += " 基础报告已完成，未配置的增强数据仅在数据来源与限制中披露。"
        profile = spec.get("report_profile", "product")
        section_calls = {
            "核心结论": None,
            "销量趋势": {"sales_volume", "sales_amount", "primary"},
            "价格趋势": {"price"},
            "排名趋势": {"rank", "bsr_rank"},
            "供货与报价": {"product_detail", "keepa_history"},
            "生命周期判断": {"sales_volume", "price", "rank", "bsr_rank", "product_detail"},
            "竞争与运营含义": {"sales_volume", "price", "rank", "bsr_rank", "product_detail"},
            "最终评价": None,
            "商品概况": {"product_detail", "primary"},
            "样本说明": {"primary"},
        }
        section_metrics = {
            "销量趋势": {"sales_volume"},
            "价格趋势": {"price"},
            "排名趋势": {"bsr_rank"} if any(item.get("metric") == "bsr_rank" for item in evidence) else {"sales_rank"},
        }
        sections = []
        for title in spec.get("expected_sections", ["核心结论", "结构化结果", "数据来源与限制"]):
            call_ids = section_calls.get(title)
            selected = [item for item in evidence if not call_ids or item["call_id"] in call_ids]
            paragraphs: List[str] = []
            bullets: List[str] = []
            if title == "核心结论" or title == "执行摘要":
                paragraphs.append(summary)
            elif profile == "trend" and call_ids:
                series = self._trend_series(evidence, call_ids, section_metrics.get(title))
                if series:
                    first, last = series[0], series[-1]
                    if title == "排名趋势":
                        best = min(item[1] for item in series)
                        worst = max(item[1] for item in series)
                        paragraphs.append(f"有效排名序列从{first[0]}延伸至{last[0]}，最新为{last[1]:g}名，期间最好{best:g}名、最差{worst:g}名；排名数值越小越好。")
                    else:
                        change = ((last[1] - first[1]) / first[1] * 100) if first[1] else 0
                        paragraphs.append(f"可用时间序列从{first[0]}延伸至{last[0]}，起点为{first[1]:g}，最新值为{last[1]:g}，区间变化约{change:+.1f}%。")
                    selected_ids = {item[2] for item in series[-8:]}
                    bullets.extend(self._evidence_display(item) for item in selected if item["id"] in selected_ids)
                elif selected:
                    paragraphs.append(f"本节获得{len(selected)}条证据，原始字段已在下方证据表中保留。")
                else:
                    paragraphs.append("本节所需辅助数据未获取，暂不作趋势判断。")
            elif selected:
                paragraphs.append(f"本节基于{len(selected)}条已采集证据整理，详细字段和值见证据表。")
                bullets.extend(f"{item['field']}：{self._evidence_display(item)}" for item in selected[:6])
            else:
                paragraphs.append("本节暂无可验证数据，不生成推测性结论。")
            sections.append({"title": title, "paragraphs": paragraphs, "bullets": bullets, "evidence_ids": [item["id"] for item in selected[:30]]})
        return {"summary": summary, "summary_evidence_ids": [item["id"] for item in evidence[:12]], "sections": sections}

    async def _generate_analysis(
        self,
        skill: Dict[str, Any],
        spec: Dict[str, Any],
        evidence: List[Dict[str, Any]],
        sources: List[Dict[str, Any]],
        normalized_data: Optional[Dict[str, Any]] = None,
        user_intent: str = "",
    ) -> Dict[str, Any]:
        fallback = self._fallback_analysis(skill, spec, evidence, sources)
        if not self.ai_summary or not evidence:
            return fallback
        call_ids = list(dict.fromkeys(item.get("call_id", "") for item in evidence))
        per_call_limit = max(1, 180 // max(1, len(call_ids)))
        evidence_sample = [
            item for call_id in call_ids
            for item in sorted(
                [entry for entry in evidence if entry.get("call_id", "") == call_id],
                key=lambda entry: 0 if entry.get("source") == "Keepa" and any(part in str(entry.get("field", "")) for part in ("最新有效值", "窗口最低", "窗口最高", "币种")) else 1,
            )[:per_call_limit]
        ][:180]
        normalized_for_prompt = {
            key: value for key, value in (normalized_data or {}).items()
            if key not in {"excluded_values", "rows"}
        }
        prompt = (
            "你是跨境电商证据分析器。只能使用给定 evidence，不得使用常识补数，不得把缺失值写成0。\n"
            "输出严格JSON，不要Markdown代码围栏。格式："
            '{"summary":"不超过240字","summary_evidence_ids":["E0001"],"sections":[{"title":"指定标题","paragraphs":["分析"],"bullets":["要点"],"evidence_ids":["E0001"]}]}。\n'
            "每个包含事实或数值的章节必须引用有效 evidence_ids；没有证据就明确写未获取。\n"
            "数据源状态为 ok 表示已经获取，不得因证据采样未包含某个字段就声称整个来源未获取；只能说明具体字段未提供。\n"
            f"技能：{skill['title']}\n报告类型：{spec.get('report_profile')}\n"
            f"用户要求：{user_intent or '按技能默认要求分析'}\n"
            f"指定章节：{json.dumps(spec.get('expected_sections', []), ensure_ascii=False)}\n"
            f"数据源状态：{json.dumps(sources, ensure_ascii=False)}\n"
            f"标准化数据：{json.dumps(normalized_for_prompt, ensure_ascii=False)}\n"
            f"evidence：{json.dumps(evidence_sample, ensure_ascii=False)}"
        )
        try:
            generated = (await self.ai_summary(prompt)).strip()
            match = re.search(r"\{.*\}", generated, re.S)
            parsed = json.loads(match.group(0) if match else generated)
            if not isinstance(parsed, dict) or not isinstance(parsed.get("sections"), list):
                return fallback
            allowed_ids = {item["id"] for item in evidence}
            by_title = {item["title"]: item for item in fallback["sections"]}
            for section in parsed["sections"]:
                if not isinstance(section, dict) or section.get("title") not in by_title:
                    continue
                section_allowed = set(by_title[section["title"]].get("evidence_ids", []))
                ids = [item for item in section.get("evidence_ids", []) if item in allowed_ids and item in section_allowed]
                paragraphs = [str(item).strip() for item in section.get("paragraphs", []) if str(item).strip()]
                bullets = [str(item).strip() for item in section.get("bullets", []) if str(item).strip()]
                if paragraphs and (ids or all("未获取" in text or "暂无" in text for text in paragraphs)):
                    by_title[section["title"]] = {"title": section["title"], "paragraphs": paragraphs, "bullets": bullets, "evidence_ids": ids}
            summary_ids = [item for item in parsed.get("summary_evidence_ids", []) if item in allowed_ids]
            summary = str(parsed.get("summary") or "").strip()[:1200] if summary_ids else fallback["summary"]
            return {"summary": summary, "summary_evidence_ids": summary_ids or fallback["summary_evidence_ids"], "sections": [by_title[item] for item in spec.get("expected_sections", [])]}
        except Exception:
            return fallback

    @staticmethod
    def _missing_sections(spec: Dict[str, Any], sources: List[Dict[str, Any]]) -> List[str]:
        unavailable = {item["call_id"] for item in sources if item["status"] != "ok"}
        if spec.get("report_profile") != "trend":
            return [item["operation"] for item in sources if not item.get("required") and item["status"] != "ok"]
        mapping = {
            "sales_amount": "销量趋势",
            "price": "价格趋势",
            "rank": "排名趋势",
            "bsr_rank": "排名趋势",
            "keepa_history": "供货与报价",
        }
        return list(dict.fromkeys(mapping[item] for item in unavailable if item in mapping))

    @staticmethod
    def _ali1688_display(value: Any, suffix: str = "") -> str:
        if value in (None, "", [], {}):
            return "详情接口未提供"
        if isinstance(value, bool):
            return "是" if value else "否"
        if isinstance(value, (list, dict)):
            return json.dumps(value, ensure_ascii=False)
        return f"{value}{suffix}"

    @staticmethod
    def _ali1688_source_list(sources: List[Dict[str, Any]]) -> str:
        labels = {"ok": "成功", "missing": "未配置", "no_result": "无业务数据", "failed": "失败"}
        return "\n".join(
            f"- {item['provider']} / {item['operation']} / {item['call_id']}：{labels.get(item['status'], item['status'])}"
            + (f"；{item['error']}" if item.get("error") else "")
            for item in sources
        )

    @classmethod
    def _ali1688_field_display(cls, row: Dict[str, Any], field: str, suffix: str = "") -> str:
        value = row.get(field)
        if value in (None, "", [], {}):
            status = (row.get("supplier_verification") or {}).get("status")
            return {"no_data": "详情暂无数据", "request_failed": "详情请求失败",
                    "identity_unconfirmed": "详情商品身份未确认"}.get(status, "字段未返回")
        result = cls._ali1688_display(value, suffix)
        if (row.get("field_sources") or {}).get(field) == "search":
            result += "（检索报价，详情未确认）" if field == "price" else "（检索值，详情未确认）"
        return result

    @classmethod
    def _ali1688_analysis(cls, normalized: Dict[str, Any]) -> Dict[str, Any]:
        target = normalized.get("target_product") or {}
        candidates = normalized.get("candidates") or []
        stats = normalized.get("filter_stats") or {}
        if candidates:
            summary = (
                f"围绕“{target.get('title') or '目标商品'}”完成图片与名称双重检索，"
                f"从图片候选 {stats.get('image_candidates', 0)} 条、名称候选 {stats.get('name_candidates', 0)} 条中，"
                f"按图片 70%、名称 30% 评分并展示 {len(candidates)}/{stats.get('requested', len(candidates))} 条，"
                f"其中双路命中 {stats.get('dual_hits', 0)} 条、图片候选补位 {stats.get('image_only_hits', 0)} 条、名称候选补位 {stats.get('name_only_hits', 0)} 条；"
                f"语义核验仅作风险标记，不减少用户要求的生成数量。"
            )
        else:
            summary = (
                f"围绕“{target.get('title') or '目标商品'}”完成图片与名称联合检索，但 Sorftime 图片检索没有返回可评分的 1688 商品。"
            )
        if stats.get("strict_dual_verification"):
            summary = (
                f"围绕“{target.get('title') or '目标商品'}”完成图片与名称双重检索，仅展示双路命中且同类商品核验通过的结果。"
                f"实际 {len(candidates)}/{stats.get('requested', 0)} 条，按图片 70%、名称 30% 评分排序；不足不补位。"
                f"单路候选排除 {stats.get('single_route_excluded', 0)} 条，同类核验未通过 {stats.get('semantic_excluded', 0)} 条。"
            )
        if stats.get("visual_verification"):
            summary = (
                f"围绕“{target.get('title') or '目标商品'}”合并图片、名称及重新获取的历史候选，"
                f"按真实图片结构 70%＋商品名称用途 30% 的模型评估分排序，展示 {len(candidates)}/{stats.get('requested', 0)} 条。"
                f"仅展示图片和商品信息核验通过的完整商品；不要求双路 ID 交集，不补位。待核验 {stats.get('verification_pending', 0)} 条。"
            )
        low_price_note = cls._ali1688_low_price_note(normalized)
        if low_price_note:
            summary = summary.replace("语义核验仅作风险标记，不减少用户要求的生成数量。", "语义核验仅作风险标记。")
            summary += " " + low_price_note
        return {
            "summary": summary,
            "summary_evidence_ids": [],
            "sections": [],
            "tables": {},
            "assessment_rows": [],
            "monitoring_items": [],
            "section_notes": {},
        }

    @classmethod
    def _render_ali1688_markdown(
        cls,
        skill: Dict[str, Any],
        generated_at: str,
        quality_status: str,
        normalized: Dict[str, Any],
        sources: List[Dict[str, Any]],
    ) -> str:
        target = normalized.get("target_product") or {}
        candidates = normalized.get("candidates") or []
        stats = normalized.get("filter_stats") or {}
        scoring = normalized.get("scoring") or {}
        quality_label = {
            "complete": "完整",
            "complete_limited": "已完成 · 增强数据未配置",
            "partial": "部分结果",
            "no_result": "无可交付结果",
            "failed": "失败",
        }.get(quality_status, quality_status)

        def cell(value: Any, suffix: str = "") -> str:
            return cls._ali1688_display(value, suffix).replace("|", "\\|").replace("\n", " ")

        def rank_cell(rank: Any, score: Any, missing: str = "详情接口未提供") -> str:
            if stats.get("visual_verification"):
                return f"检索第 {rank} 名" if rank else missing
            if rank in (None, ""):
                return missing
            return f"第 {rank} 名（{cell(score, '%')}）"

        lines = [
            f"# {skill['title']}", "",
            f"生成时间：{generated_at}",
            f"数据状态：{quality_label}", "",
            "## 目标商品", "",
            f"- 输入类型：{cell(target.get('input_type'))}",
            f"- 商品 ID：{cell(target.get('id'))}",
            f"- 商品名称：{cell(target.get('title'))}",
            f"- 检索名称：{cell(target.get('search_name'))}",
            f"- 主图：![目标商品主图]({target.get('image_url')})" if str(target.get("image_url") or "").startswith(("http://", "https://")) else f"- 主图：{cell(target.get('image_url'))}",
            f"- 来源：{cell(target.get('source'))}", "",
            "## 筛选说明", "",
            f"- {scoring.get('method', '图片搜索归一化排名 70% + 商品名称搜索归一化排名 30%')}",
            "- 图片与名称候选合并去重后共同构成结果池；未进入某一路候选时，该路分数记为 0。",
            f"- 用户要求生成 {stats.get('requested', 0)} 条，实际按综合相似度从高到低展示 {stats.get('returned', 0)} 条；只有 Sorftime 图片候选本身不足时才允许少于要求数量。",
            f"- 图片检索去重候选 {stats.get('image_candidates', 0)} 条；名称检索去重候选 {stats.get('name_candidates', 0)} 条；ID 双路交集 {stats.get('id_overlap', 0)} 条；图片候选补位 {stats.get('image_only_hits', 0)} 条；名称候选补位 {stats.get('name_only_hits', 0)} 条；语义核验建议复核 {stats.get('semantic_review_required', 0)} 条。",
            "- 语义核验用于风险提示，不参与删减结果；请优先复核被标记的商品图片、标题和用途。",
            "- 供应商名称暂未获取时，字段核验说明区分详情请求失败、暂无数据、名称字段为空或商品身份未确认；搜索摘要名称不作为已确认店铺名称。",
            f"- 实际检索 {stats.get('pages_fetched', 0)} 页，用户设置的检索范围为 {stats.get('search_pages_limit', stats.get('pages_fetched', 0))} 页；仅在两路都没有新增商品时提前停止。", "",
            "## 货源对比", "",
        ]
        low_price_note = cls._ali1688_low_price_note(normalized)
        if stats.get("strict_dual_verification"):
            lines = [line for line in lines if not any(marker in line for marker in (
                "共同构成结果池", "只有 Sorftime 图片候选本身不足", "语义核验用于风险提示"))]
            lines[-2:-2] = [
                f"- 仅展示图片和名称双路命中、同类商品核验通过的商品；最多 {stats.get('requested', 0)} 条，实际 {len(candidates)} 条，不足不补位。",
                f"- 单路候选排除 {stats.get('single_route_excluded', 0)} 条，同类核验未通过 {stats.get('semantic_excluded', 0)} 条。", "",
            ]
        if low_price_note:
            lines = [line.replace("只有 Sorftime 图片候选本身不足时才允许少于要求数量", "价格筛选后剩余候选不足时，按实际数量展示") for line in lines]
            lines[-2:-2] = ["### 价格筛选", "", low_price_note, ""]
        if stats.get("visual_verification"):
            lines = [line for line in lines if not any(marker in line for marker in ("共同构成结果池", "用户要求生成", "语义核验用于风险提示", "图片候选补位"))]
            lines[-2:-2] = [f"仅展示真实图片与商品信息核验通过的商品；最多 {stats.get('requested', 0)} 条，实际 {len(candidates)} 条，不补位。图片结构分占70%，名称用途分占30%，搜索排名不再计入最终评分。待核验 {stats.get('verification_pending', 0)} 条。", ""]
        if candidates:
            headers = ["序号", "候选图片", "综合相似度", "匹配方式", "图片排名", "名称排名", "商品", "1688 ID", "价格", "MOQ", "一件代发", "近30天销量", "复购率", "供应商", "发货地", "服务评分", "发货时效"]
            lines.extend(["| " + " | ".join(headers) + " |", "|" + "|".join("---" for _ in headers) + "|"])
            for fallback_index, row in enumerate(candidates, start=1):
                def field_cell(field: str, suffix: str = "") -> str:
                    return cell(cls._ali1688_field_display(row, field, suffix))
                title = cell(row.get("title"))
                url = str(row.get("url") or "")
                product = f"[{title}]({url})" if url.startswith(("http://", "https://")) else title
                matched_by = set(row.get("matched_by") or [])
                if matched_by == {"image_search", "name_search"}:
                    match_label = "双路命中"
                elif matched_by == {"name_search"}:
                    match_label = "名称候选补位"
                elif float(row.get("image_match_score") or 0) >= ALI1688_HIGH_IMAGE_SCORE:
                    match_label = "强图片补录"
                else:
                    match_label = "图片候选补位"
                if stats.get("visual_verification"):
                    match_label = "历史候选重新核验" if row.get("historical_candidate") else "图片与商品信息已核验"
                    product += f"（图片核验 {cell(row.get('visual_match_score'))} 分；名称用途 {cell(row.get('name_content_score'))} 分）"
                values = [
                    cell(row.get("display_index") or fallback_index),
                    f"![候选商品图片]({row.get('photo') or row.get('image_url')})" if str(row.get("photo") or row.get("image_url") or "").startswith(("http://", "https://")) else "详情接口未提供",
                    cell(row.get("similarity"), " 分" if stats.get("visual_verification") else "%"), match_label,
                    rank_cell(row.get("image_rank"), row.get("image_match_score"), "未进入图片候选"), rank_cell(row.get("name_rank"), row.get("name_match_score"), "未进入名称候选"),
                    product, cell(row.get("product_id")), field_cell("price", " 元"),
                    field_cell("min_order_quantity"), field_cell("is_drop_shipping"),
                    field_cell("sales_of_30d"), field_cell("repurchase_rate", "%"),
                    cell(row.get("store_name") or "供应商名称暂未获取"), field_cell("shipping_origin"),
                    field_cell("service_score"), field_cell("shipping_time"),
                ]
                lines.append("| " + " | ".join(values) + " |")
            warnings = [
                f"- {row.get('product_id')}：{'；'.join(row.get('field_warnings') or [])}"
                for row in candidates if row.get("field_warnings")
            ]
            warnings.extend(
                f"- {row.get('product_id')}：语义核验为低匹配，因生成数量要求保留，请重点复核图片、标题和用途"
                for row in candidates if not row.get("semantic_passed", True)
            )
            if warnings:
                lines.extend(["", "### 字段核验说明", "", *warnings])
        else:
            lines.append("暂无通过当前价格条件、双路命中及同类商品核验的候选，不使用无关商品补位。" if stats.get("strict_dual_verification") else "Sorftime 图片检索没有返回可评分的候选商品，因此无法达到用户要求的生成数量。")
            if stats.get("visual_verification"):
                lines[-1] = "暂无通过图片与商品信息核验的商品；图片不可读或核验失败的候选列为待核验，不作为合格结果展示。"
        excluded = (normalized.get("low_price_filter") or {}).get("excluded") or []
        if excluded:
            lines.extend(["", "## 价格筛选排除清单", "", "| 商品 ID | 商品 | 检索价格（元） | 排除原因 |", "|---|---|---|---|"])
            lines.extend(f"| {cell(row.get('product_id'))} | {cell(row.get('title'))} | {cell(row.get('price'))} | {cell(row.get('reason') or '低于候选均价的 50%')} |" for row in excluded)
        lines.extend(["", "## 数据来源与限制", "", cls._ali1688_source_list(sources), ""])
        if stats.get("visual_verification"):
            lines.extend(["## 核验记录", "", *[f"- {cell(r.get('product_id'))}：{cell(r.get('verification_status'))}；{cell(r.get('semantic_reason'))}" for r in normalized.get("verification_audit", [])]])
            lines = [line.replace("综合相似度", "综合匹配评分") for line in lines]
        return "\n".join(lines)

    @classmethod
    def _render_ali1688_html(
        cls,
        skill: Dict[str, Any],
        generated_at: str,
        quality_status: str,
        normalized: Dict[str, Any],
        sources: List[Dict[str, Any]],
    ) -> str:
        target = normalized.get("target_product") or {}
        candidates = normalized.get("candidates") or []
        stats = normalized.get("filter_stats") or {}
        scoring = normalized.get("scoring") or {}
        quality_label = {
            "complete": "已取得结果",
            "complete_limited": "已完成 · 增强数据未配置",
            "partial": "部分结果",
            "no_result": "无可交付结果",
            "failed": "报告失败",
        }.get(quality_status, quality_status)

        def text(value: Any, suffix: str = "") -> str:
            return html.escape(cls._ali1688_display(value, suffix))

        def money(value: Any) -> str:
            return text(value, " 元")

        def rank_text(rank: Any, score: Any, missing: str = "详情接口未提供") -> str:
            if stats.get("visual_verification"):
                return f"检索第 {rank} 名" if rank else missing
            if rank in (None, ""):
                return missing
            return f"第 {html.escape(str(rank))} 名 · {text(score, '%')}"

        def safe_url(value: Any) -> str:
            url = str(value or "")
            return html.escape(url, quote=True) if url.startswith(("http://", "https://")) else ""

        def chips(value: Any) -> str:
            if not isinstance(value, list) or not value:
                return '<span class="missing">详情接口未提供</span>'
            aliases = {"super_factory": "超级工厂", "powerful_merchants": "实力商家", "tp_member": "诚信通"}
            return "".join(f'<span class="chip">{html.escape(aliases.get(str(item), str(item)))}</span>' for item in value)

        target_image = safe_url(target.get("image_url"))
        target_link = safe_url(target.get("url"))
        target_visual = f'<img src="{target_image}" alt="目标商品主图" referrerpolicy="no-referrer">' if target_image else '<div class="image-missing">暂无主图</div>'
        target_title = text(target.get("title"))
        if target_link:
            target_title = f'<a href="{target_link}" target="_blank" rel="noopener noreferrer">{target_title}</a>'

        rows_html: List[str] = []
        for fallback_index, row in enumerate(candidates, start=1):
            def field_text(field: str, suffix: str = "") -> str:
                return html.escape(cls._ali1688_field_display(row, field, suffix))
            display_index = row.get("display_index") or fallback_index
            photo = safe_url(row.get("photo") or row.get("image_url"))
            link = safe_url(row.get("url"))
            title = text(row.get("title"))
            title_html = f'<a href="{link}" target="_blank" rel="noopener noreferrer">{title}</a>' if link else title
            original_image_html = f'<img src="{target_image}" alt="目标原图" referrerpolicy="no-referrer">' if target_image else '<div class="thumb-missing">暂无图片</div>'
            candidate_image_html = f'<img src="{photo}" alt="{title}" loading="lazy" referrerpolicy="no-referrer">' if photo else '<div class="thumb-missing">暂无图片</div>'
            if target_link:
                original_image_html = f'<a href="{target_link}" target="_blank" rel="noopener noreferrer">{original_image_html}</a>'
            if link:
                candidate_image_html = f'<a href="{link}" target="_blank" rel="noopener noreferrer">{candidate_image_html}</a>'
            comparison_html = (
                '<div class="image-compare">'
                f'<div class="compare-side"><span>目标原图</span><div class="compare-frame">{original_image_html}</div></div>'
                '<strong class="vs-badge">VS</strong>'
                f'<div class="compare-side"><span>候选商品</span><div class="compare-frame">{candidate_image_html}</div></div>'
                '</div>'
            )
            detail = row.get("service_score_detail")
            detail_html = ""
            if isinstance(detail, list) and detail:
                detail_html = '<details><summary>评分明细</summary>' + "".join(
                    f'<span>{text(item.get("title"))} {text(item.get("score"))}</span>' for item in detail if isinstance(item, dict)
                ) + "</details>"
            warnings = [html.escape(str(item)) for item in (row.get("field_warnings") or [])]
            if not row.get("semantic_passed", True):
                warnings.append("语义核验为低匹配，因生成数量要求保留，请重点复核图片、标题和用途")
            warning_html = (
                '<details class="row-audit"><summary>字段核验说明</summary>'
                + "".join(f'<small>{item}</small>' for item in warnings) + "</details>"
                if warnings else ""
            )
            matched_by = set(row.get("matched_by") or [])
            if matched_by == {"image_search", "name_search"}:
                match_label = "双路命中"
            elif matched_by == {"name_search"}:
                match_label = "名称候选补位"
            elif float(row.get("image_match_score") or 0) >= ALI1688_HIGH_IMAGE_SCORE:
                match_label = "强图片补录"
            else:
                match_label = "图片候选补位"
            if stats.get("visual_verification"):
                match_label = f"图片核验 {text(row.get('visual_match_score'))} 分 / 名称用途 {text(row.get('name_content_score'))} 分"
                if row.get("historical_candidate"):
                    match_label += " · 历史候选重新核验"
            rows_html.append(f"""
                <tr>
                    <td class="row-number"><strong>{html.escape(str(display_index))}</strong></td>
                    <td class="comparison">{comparison_html}</td>
                    <td class="similarity"><strong>{text(row.get('similarity'), ' 分' if stats.get('visual_verification') else '%')}</strong><span>方式 {match_label}</span><span>图片 {rank_text(row.get('image_rank'), row.get('image_match_score'), '未进入图片候选')}</span><span>名称 {rank_text(row.get('name_rank'), row.get('name_match_score'), '未进入名称候选')}</span></td>
                    <td class="product"><div><strong>{title_html}</strong><span>ID {text(row.get('product_id'))}</span><span>上架 {field_text('online_date')}</span>{warning_html}</div></td>
                    <td><strong class="price">{money(row.get('price')) if row.get('price') is not None else field_text('price')}</strong>{'<span>检索报价，详情未确认</span>' if (row.get('field_sources') or {}).get('price') == 'search' else ''}<span>MOQ {field_text('min_order_quantity')}</span><span>一件代发 {field_text('is_drop_shipping')}</span></td>
                    <td><strong>{text(row.get('store_name') or '供应商名称暂未获取')}</strong><div class="chips">{chips(row.get('merchant_identities')) if row.get('merchant_identities') else field_text('merchant_identities')}</div><span>{field_text('shipping_origin')}</span></td>
                    <td><strong>{field_text('sales_of_30d')}</strong><span>近30天销量</span><span>复购率 {field_text('repurchase_rate', '%')}</span></td>
                    <td><strong>{field_text('service_score')}</strong><span>综合服务分</span>{detail_html}</td>
                    <td><strong>{field_text('shipping_time')}</strong><span>发货地 {field_text('shipping_origin')}</span></td>
                </tr>
            """)
        table_html = (
            '<div class="table-wrap"><table><thead><tr><th class="row-number">序号</th><th>图片对比</th><th>综合相似度</th><th>商品信息</th><th>价格与起订</th><th>供应商信息</th><th>销售表现</th><th>服务保障</th><th>发货履约</th></tr></thead><tbody>'
            + "".join(rows_html) + "</tbody></table></div>"
            if rows_html else
            '<div class="empty"><strong>没有可评分的图片候选</strong><p>Sorftime 图片检索没有返回商品，因此无法达到用户要求的生成数量。</p></div>'
        )
        if not rows_html and stats.get("strict_dual_verification"):
            table_html = '<div class="empty"><strong>暂无通过双重验证的商品</strong><p>当前价格条件下，没有同时命中图片与名称检索且通过同类商品核验的候选；不使用无关商品补位。</p></div>'
        source_labels = {"ok": "成功", "no_result": "无结果", "missing": "未配置", "failed": "失败"}
        source_html = "".join(
            f'<li class="{html.escape(item["status"])}"><strong>{html.escape(item["provider"])}</strong><span>{html.escape(item["operation"])} · {html.escape(item["call_id"])}</span><em>{source_labels.get(item["status"], html.escape(item["status"]))}</em>'
            + (f'<small>{html.escape(item["error"])}</small>' if item.get("error") else "") + "</li>"
            for item in sources
        )
        low_price_note = cls._ali1688_low_price_note(normalized)
        low_price_html = f'<div class="data-note">{html.escape(low_price_note)}</div>' if low_price_note else ""
        excluded = (normalized.get("low_price_filter") or {}).get("excluded") or []
        if excluded:
            low_price_html += '<details class="sources"><summary>价格筛选排除清单（' + str(len(excluded)) + ' 条）</summary><ul>'
            low_price_html += "".join(f'<li><strong>{text(row.get("product_id"))}</strong><span>{text(row.get("title"))} · {text(row.get("reason") or "低于候选均价的 50%")}</span><em>{money(row.get("price"))}</em></li>' for row in excluded)
            low_price_html += '</ul></details>'
        quantity_note = (
            "价格筛选后剩余候选不足时，按实际数量展示；缺价商品保留。"
            if low_price_note else "只有 Sorftime 两路候选合并后仍少于要求数量时，最终显示才会不足。"
        )
        selection_note = (
            "图片与名称候选合并去重，价格筛选后按综合评分选取指定数量；语义核验仅标记复核风险。"
            if low_price_note else "图片与名称候选合并去重后评分，语义核验优先保留完整同类商品；数量不足时保留最高分候选并明确标记复核风险。"
        )
        if stats.get("strict_dual_verification"):
            quantity_note = "仅展示双路命中且同类商品核验通过的商品，数量为上限；不足按实际数量展示，不补位。"
            selection_note = "图片与名称候选合并去重，经价格筛选、双路命中及同类商品核验后按综合评分排序。"
        route_label = "双路 / 图片补位 / 名称补位"
        review_label = "语义建议复核 / 最终显示"
        if stats.get("visual_verification"):
            quantity_note = "仅展示真实图片与商品信息核验通过的完整商品，不要求两路检索 ID 交集；最多展示要求数量，不足不补位。"
            selection_note = "两路及重新获取的历史候选合并，经价格、商品信息和真实图片核验后排序；搜索排名不是图片匹配分。"
            route_label = "双路来源 / 图片来源 / 名称来源"
            review_label = "待核验 / 最终显示"
            stats = {**stats, "semantic_review_required": stats.get("verification_pending", 0)}
            table_html = table_html.replace("综合相似度", "综合匹配评分")
            if not rows_html:
                table_html = '<div class="empty"><strong>暂无完成图片与商品信息核验的合格商品</strong><p>请查看核验记录：明确异品与图片不可读、模型核验失败分别记录，不使用未核验商品补位。</p></div>'
            audit_rows = [r for r in normalized.get("verification_audit", []) if r.get("verification_status") != "verified"]
            low_price_html += '<details class="sources"><summary>未入选核验记录（' + str(len(audit_rows)) + ' 条）</summary><ul>'
            low_price_html += ''.join(f'<li><strong>{text(r.get("product_id"))}</strong><span>{text(r.get("semantic_reason"))}</span><em>{"待核验" if r.get("verification_status") == "pending" else "不符合"}</em></li>' for r in audit_rows) + '</ul></details>'
        return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>{html.escape(skill['title'])}</title><style>
        :root{{--bg:#0c121d;--panel:#141d2a;--panel2:#101824;--line:#2b394d;--text:#eef3fb;--muted:#92a2b8;--accent:#5ee7bb;--blue:#7db7ff;--warn:#ffc46b}}*{{box-sizing:border-box}}html{{scrollbar-width:thin;scrollbar-color:#526177 var(--bg)}}body{{margin:0;background:var(--bg);color:var(--text);font:14px/1.6 "Microsoft YaHei",system-ui,sans-serif}}a{{color:inherit;text-decoration:none}}main{{max-width:1540px;margin:auto;padding:28px}}header{{display:grid;grid-template-columns:210px minmax(0,1fr);gap:24px;padding:22px;border:1px solid var(--line);border-radius:20px;background:linear-gradient(145deg,#172231,#101722)}}.target-visual{{height:190px;border-radius:15px;background:#fff;overflow:hidden;display:grid;place-items:center}}.target-visual img{{width:100%;height:100%;object-fit:contain}}.image-missing,.thumb-missing{{color:#65758b}}.eyebrow{{color:var(--blue);font-size:11px;font-weight:800;letter-spacing:.15em}}h1{{margin:5px 0 12px;font-size:28px;line-height:1.25}}.target-id,.target-meta{{display:flex;flex-wrap:wrap;gap:8px;color:var(--muted)}}.target-id span,.target-meta span{{padding:5px 9px;border:1px solid var(--line);border-radius:8px;background:var(--panel2)}}.metrics{{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:9px;margin:16px 0}}.metric{{padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:var(--panel)}}.metric span{{display:block;color:var(--muted);font-size:11px}}.metric strong{{font-size:20px}}.formula{{padding:11px 14px;border-left:3px solid var(--accent);border-radius:0 10px 10px 0;background:#10221f;color:#b8eadb}}.data-note{{margin-top:10px;padding:10px 13px;border:1px solid #3b4657;border-radius:10px;background:#111a26;color:#aebbd0;font-size:11px}}.table-wrap{{overflow:auto;margin-top:16px;border:1px solid var(--line);border-radius:16px;background:var(--panel)}}table{{width:100%;min-width:1460px;border-collapse:collapse}}th{{position:sticky;top:0;z-index:2;padding:12px;text-align:left;white-space:nowrap;background:var(--panel2);color:#9fb0c7;font-size:11px}}td{{padding:14px 12px;border-top:1px solid var(--line);vertical-align:top}}td>strong,td>span{{display:block}}td>span{{color:var(--muted);font-size:11px;margin-top:4px}}.comparison{{min-width:284px}}.image-compare{{display:grid;grid-template-columns:112px 34px 112px;gap:7px;align-items:center}}.compare-side>span{{display:block;margin-bottom:5px;color:var(--muted);font-size:10px;text-align:center}}.compare-frame{{width:112px;height:112px;overflow:hidden;border:1px solid #dfe6ef;border-radius:11px;background:#fff;display:grid;place-items:center}}.compare-frame>a{{display:block;width:100%;height:100%}}.compare-frame img{{display:block;width:100%;height:100%;object-fit:contain}}.vs-badge{{width:34px;height:34px;border:1px solid color-mix(in srgb,var(--accent) 40%,var(--line));border-radius:50%;background:#10241f;color:var(--accent);display:grid;place-items:center;font-size:11px;letter-spacing:.04em}}.similarity strong{{font-size:22px;color:var(--accent)}}.product{{min-width:270px}}.product>div{{min-width:0}}.product strong{{display:-webkit-box;max-width:360px;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:3;line-height:1.45}}.row-audit{{margin-top:9px;padding:7px 9px;border:1px solid #3b4657;border-radius:8px;background:#111a26}}.row-audit summary{{font-size:10px}}.row-audit small{{display:block;margin-top:5px;color:var(--warn);font-size:10px;line-height:1.45}}.price{{color:#ff9f5a;font-size:17px}}.chips{{display:flex;flex-wrap:wrap;gap:4px;margin:7px 0}}.chip{{padding:2px 6px!important;border-radius:999px;background:#1e3040;color:#a9c5dc!important;font-size:9px!important}}details{{margin-top:8px}}details summary{{cursor:pointer;color:var(--blue);font-size:10px}}details span{{display:block;color:var(--muted);font-size:10px}}.missing{{color:#748197!important;font-weight:500!important}}.empty{{margin-top:16px;padding:50px 22px;text-align:center;border:1px dashed var(--line);border-radius:16px;background:var(--panel)}}.empty strong{{font-size:19px}}.empty p{{color:var(--muted)}}.sources{{margin-top:18px;border:1px solid var(--line);border-radius:15px;background:var(--panel2)}}.sources>summary{{cursor:pointer;padding:16px 18px;font-weight:800}}.sources ul{{margin:0;padding:0 18px 16px;list-style:none}}.sources li{{display:grid;grid-template-columns:140px minmax(0,1fr) 60px;gap:10px;padding:8px 0;border-top:1px solid var(--line)}}.sources span,.sources small{{color:var(--muted)}}.sources em{{font-style:normal;text-align:right}}.sources .ok em{{color:var(--accent)}}.sources .failed em,.sources .missing em{{color:var(--warn)}}.sources small{{grid-column:2/4}}@media(max-width:760px){{main{{padding:14px}}header{{grid-template-columns:1fr}}.target-visual{{height:240px}}.metrics{{grid-template-columns:repeat(2,minmax(0,1fr))}}.sources li{{grid-template-columns:1fr}}.sources small{{grid-column:auto}}}}
        </style><style>.row-number{{position:sticky;left:0;width:50px;min-width:50px;text-align:center}}th.row-number{{z-index:4;background:var(--panel2)}}td.row-number{{z-index:1;vertical-align:middle;background:var(--panel)}}td.row-number strong{{width:30px;height:30px;margin:auto;border:1px solid color-mix(in srgb,var(--accent) 38%,var(--line));border-radius:9px;background:#10241f;color:var(--accent);display:grid;place-items:center;font-size:14px}}.sources .no_result em{{color:var(--warn)}}</style></head><body><main><header><div class="target-visual">{target_visual}</div><div><div class="eyebrow">TARGET PRODUCT · 图片优先货源匹配</div><h1>{target_title}</h1><div class="target-id"><span>{text(target.get('input_type'))}</span><span>{text(target.get('id'))}</span><span>{text(target.get('source'))}</span></div><div class="target-meta"><span>检索名称：{text(target.get('search_name'))}</span><span>生成时间：{html.escape(generated_at)}</span><span>状态：{html.escape(quality_label)}</span></div></div></header><div class="metrics"><div class="metric"><span>图片检索候选（去重）</span><strong>{stats.get('image_candidates', 0)}</strong></div><div class="metric"><span>名称检索候选（去重）</span><strong>{stats.get('name_candidates', 0)}</strong></div><div class="metric"><span>评分候选 / 要求数量</span><strong>{stats.get('scored_candidates', 0)} / {stats.get('requested', 0)}</strong></div><div class="metric"><span>{route_label}</span><strong>{stats.get('dual_hits', 0)} / {stats.get('image_only_hits', 0)} / {stats.get('name_only_hits', 0)}</strong></div><div class="metric"><span>{review_label}</span><strong>{stats.get('semantic_review_required', 0)} / {stats.get('returned', 0)}</strong></div><div class="metric"><span>已检索 / 检索范围</span><strong>{stats.get('pages_fetched', 0)} / {stats.get('search_pages_limit', stats.get('pages_fetched', 0))} 页</strong></div></div><div class="formula">{html.escape(scoring.get('method', '图片搜索归一化排名 70% + 商品名称搜索归一化排名 30%'))}；{selection_note}</div><div class="data-note">最终结果按综合匹配评分从高到低排列。{quantity_note}缺失信息按实际情况标为“字段未返回”“详情暂无数据”“详情请求失败”或“详情商品身份未确认”。检索报价保留并参与价格筛选，注明“详情未确认”，不冒充已核实详情价格。供应商名称暂未获取时，请展开字段核验说明查看是请求失败、暂无数据、字段为空还是商品身份未确认。</div>{low_price_html}{table_html}<details class="sources"><summary>数据来源与调用记录</summary><ul>{source_html}</ul></details></main></body></html>"""

    @staticmethod
    def _render_markdown(skill: Dict[str, Any], generated_at: str, quality_status: str, analysis: Dict[str, Any], evidence: List[Dict[str, Any]], sources: List[Dict[str, Any]]) -> str:
        quality_label = {"complete": "完整", "complete_limited": "已完成 · 增强数据未配置", "partial": "部分结果", "no_result": "无可交付结果", "failed": "失败"}.get(quality_status, quality_status)
        context = analysis.get("context") or {}
        lines = [f"# {skill['title']}", ""]
        identity = []
        if context.get("input_value"):
            identity.append(f"{context.get('input_label', '输入')}：{context['input_value']}")
        if context.get("brand"):
            identity.append(f"品牌：{context['brand']}")
        if context.get("product_name"):
            identity.append(f"商品：{context['product_name']}")
        if context.get("site"):
            identity.append(f"站点：{context['site']}")
        if identity:
            lines.extend(["　".join(identity), ""])
        lines.extend([
            f"生成时间：{generated_at}",
            f"数据状态：{quality_label}",
            f"来源覆盖：{context.get('source_successful', sum(item.get('status') == 'ok' for item in sources))}/{context.get('source_total', len(sources))}；可追溯证据：{context.get('evidence_count', len(evidence))} 条",
            "",
            f"> {analysis['summary']}",
            "",
        ])
        evidence_by_id = {item["id"]: item for item in evidence}
        referenced_ids: List[str] = []
        for section in analysis["sections"]:
            lines.extend([f"## {section['title']}", ""])
            for text in section.get("paragraphs", []):
                lines.extend([text, ""])
            table = (analysis.get("tables") or {}).get(section["title"])
            if table and table.get("rows"):
                columns = [str(item) for item in table.get("columns", [])]
                lines.append("| " + " | ".join(item.replace("|", "\\|") for item in columns) + " |")
                lines.append("|" + "|".join("---" for _ in columns) + "|")
                for row in table["rows"]:
                    lines.append("| " + " | ".join(str(item).replace("|", "\\|") for item in row) + " |")
                lines.append("")
            for bullet in section.get("bullets", []):
                lines.append(f"- {bullet}")
            note = (analysis.get("section_notes") or {}).get(section["title"])
            if note:
                lines.extend(["", f"> {note}"])
            ids = [item for item in section.get("evidence_ids", []) if item in evidence_by_id]
            if ids:
                referenced_ids.extend(item for item in ids if item not in referenced_ids)
                lines.extend(["", f"证据编号：{', '.join(ids[:24])}"])
            if section["title"] == "最终评价" and analysis.get("assessment_rows"):
                lines.extend(["", "### 综合评价", "", "| 维度 | 评价 | 置信度 |", "|---|---|---|"])
                for row in analysis["assessment_rows"]:
                    lines.append("| " + " | ".join(str(item).replace("|", "\\|") for item in row) + " |")
            if section["title"] == "最终评价" and analysis.get("monitoring_items"):
                lines.extend(["", "### 未来2–4周建议重点监控", ""])
                lines.extend(f"{index}. {item}" for index, item in enumerate(analysis["monitoring_items"], start=1))
            lines.append("")
        if referenced_ids:
            lines.extend(["## 证据附录", "", "| 证据 | 来源 | 字段 | 值 |", "|---|---|---|---|"])
            for evidence_id in referenced_ids[:120]:
                item = evidence_by_id[evidence_id]
                value = CrossBorderRuntime._evidence_display(item).replace("|", "\\|")
                lines.append(f"| {evidence_id} | {item['source']} | {item['field']} | {value} |")
            lines.append("")
        lines.extend(["## 数据来源与限制", ""])
        lines.extend(f"- {item['provider']} / {item['operation']}：{item['status']}{'；' + item['error'] if item.get('error') else ''}" for item in sources)
        return "\n".join(part if isinstance(part, str) else "\n".join(part) for part in lines) + "\n"

    @staticmethod
    def _render_html(skill: Dict[str, Any], generated_at: str, quality_status: str, analysis: Dict[str, Any], evidence: List[Dict[str, Any]], sources: List[Dict[str, Any]]) -> str:
        evidence_by_id = {item["id"]: item for item in evidence}
        context = analysis.get("context") or {}

        def semantic_table(table: Dict[str, Any], class_name: str = "semantic-table") -> str:
            if not table or not table.get("rows"):
                return ""
            columns = "".join(f"<th>{html.escape(str(item))}</th>" for item in table.get("columns", []))
            rows = "".join(
                "<tr>" + "".join(f"<td>{html.escape(str(value))}</td>" for value in row) + "</tr>"
                for row in table["rows"]
            )
            return f'<div class="table-wrap {class_name}"><table><thead><tr>{columns}</tr></thead><tbody>{rows}</tbody></table></div>'

        section_html = []
        for index, section in enumerate(analysis["sections"], start=1):
            paragraphs = "".join(f"<p>{html.escape(text)}</p>" for text in section.get("paragraphs", []))
            bullets = "<ul>" + "".join(f"<li>{html.escape(text)}</li>" for text in section.get("bullets", [])) + "</ul>" if section.get("bullets") else ""
            table = semantic_table((analysis.get("tables") or {}).get(section["title"]) or {})
            note_text = (analysis.get("section_notes") or {}).get(section["title"])
            note = f'<div class="data-note">{html.escape(note_text)}</div>' if note_text else ""
            ids = [item for item in section.get("evidence_ids", []) if item in evidence_by_id]
            evidence_details = ""
            if ids:
                rows_html = "".join(
                    f"<tr><td><code>{item_id}</code></td><td>{html.escape(str(evidence_by_id[item_id]['source']))}</td><td>{html.escape(str(evidence_by_id[item_id]['field']))}</td><td>{html.escape(CrossBorderRuntime._evidence_display(evidence_by_id[item_id]))}</td></tr>"
                    for item_id in ids[:24]
                )
                evidence_details = f'<details class="evidence"><summary>查看证据（{len(ids)}条）</summary><div class="table-wrap"><table><thead><tr><th>证据</th><th>来源</th><th>字段</th><th>值</th></tr></thead><tbody>{rows_html}</tbody></table></div></details>'
            assessment = ""
            monitoring = ""
            if section["title"] == "最终评价" and analysis.get("assessment_rows"):
                assessment = '<h3>综合评价</h3>' + semantic_table({"columns": ["维度", "评价", "置信度"], "rows": analysis["assessment_rows"]}, "assessment-table")
            if section["title"] == "最终评价" and analysis.get("monitoring_items"):
                monitoring = '<div class="monitoring"><h3>未来2–4周建议重点监控</h3><ol>' + "".join(f"<li>{html.escape(str(item))}</li>" for item in analysis["monitoring_items"]) + "</ol></div>"
            section_html.append(f"<section><div class=\"section-index\">{index:02d}</div><div class=\"section-body\"><h2>{html.escape(section['title'])}</h2>{paragraphs}{table}{bullets}{note}{assessment}{monitoring}{evidence_details}</div></section>")
        source_labels = {"ok": "成功", "missing": "未配置", "failed": "失败"}
        source_html = "".join(
            f"<li class=\"{html.escape(item['status'])}\"><strong>{html.escape(item['provider'])}</strong><span>{html.escape(item['operation'])}</span><em>{html.escape(source_labels.get(item['status'], item['status']))}</em>{'<small>' + html.escape(item['error']) + '</small>' if item.get('error') else ''}{'<small>回退自：' + html.escape(item['fallback_from']) + '</small>' if item.get('fallback_from') else ''}</li>"
            for item in sources
        )
        quality_label = {"complete": "已取得结果", "complete_limited": "已完成 · 增强数据未配置", "partial": "部分结果", "no_result": "无可交付结果", "failed": "报告失败"}.get(quality_status, quality_status)
        quality_good = quality_status in {"complete", "complete_limited"}
        identity_items = []
        if context.get("input_value"):
            identity_items.append((context.get("input_label", "输入"), context["input_value"]))
        if context.get("brand"):
            identity_items.append(("品牌", context["brand"]))
        if context.get("product_name"):
            identity_items.append(("商品", context["product_name"]))
        if context.get("site"):
            identity_items.append(("站点", context["site"]))
        identity_html = "".join(f'<div class="identity-item"><span>{html.escape(str(label))}</span><strong>{html.escape(str(value))}</strong></div>' for label, value in identity_items)
        provider_text = "、".join(context.get("providers") or []) or "暂无可用来源"
        source_total = context.get("source_total", len(sources))
        source_successful = context.get("source_successful", sum(item.get("status") == "ok" for item in sources))
        evidence_count = context.get("evidence_count", len(evidence))
        return f"""<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><link rel=\"icon\" href=\"data:,\"><title>{html.escape(skill['title'])}</title><style>
        html{{scrollbar-width:thin;scrollbar-color:#526177 #0c121d}}::-webkit-scrollbar{{width:10px;height:10px}}::-webkit-scrollbar-track{{background:#0c121d}}::-webkit-scrollbar-thumb{{background:#526177;border:2px solid #0c121d;border-radius:999px}}::-webkit-scrollbar-thumb:hover{{background:#718198}}::-webkit-scrollbar-corner{{background:#0c121d}}
        :root{{--bg:#0c121d;--panel:#141d2a;--panel2:#101824;--line:#2b394d;--text:#eef3fb;--muted:#92a2b8;--accent:#dbe4f2;--good:#38d39f;--warn:#f0a84b}}*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--text);font:15px/1.75 Inter,\"Microsoft YaHei\",system-ui}}main{{max-width:1180px;margin:auto;padding:48px 32px 80px}}header{{padding:30px;border:1px solid var(--line);background:linear-gradient(145deg,#172231,#101722);border-radius:24px}}.eyebrow{{color:#90a7c5;font-size:12px;letter-spacing:.18em;text-transform:uppercase}}h1{{font-size:34px;margin:8px 0 12px}}h3{{margin:24px 0 10px;font-size:16px}}.identity{{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 18px}}.identity-item{{display:flex;gap:8px;max-width:100%;padding:7px 11px;border:1px solid var(--line);border-radius:10px;background:#101925}}.identity-item span{{color:var(--muted)}}.identity-item strong{{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}}.meta{{display:flex;align-items:center;flex-wrap:wrap;gap:10px;color:var(--muted)}}.quality{{display:inline-flex;padding:6px 12px;border-radius:999px;background:{'#123c34' if quality_good else '#3c2d19'};color:{'#65e3b7' if quality_good else '#ffc46b'};font-weight:700}}.summary{{font-size:18px;margin:22px 0 0;padding:20px;border-left:3px solid var(--accent);background:#0e1622;border-radius:0 14px 14px 0}}.coverage{{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:14px}}.coverage div{{padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:#101925}}.coverage span{{display:block;color:var(--muted);font-size:12px}}.coverage strong{{font-size:16px}}section{{display:grid;grid-template-columns:52px minmax(0,1fr);gap:14px;margin-top:22px;padding:26px;border:1px solid var(--line);background:var(--panel);border-radius:20px}}.section-index{{font:700 13px/28px ui-monospace;color:#7890ae}}.section-body{{min-width:0}}h2{{margin:0 0 12px;font-size:22px}}p{{color:#d8e0eb}}li{{margin:5px 0}}.table-wrap{{overflow:auto;margin-top:18px;border:1px solid var(--line);border-radius:12px}}table{{width:100%;border-collapse:collapse;font-size:13px}}th,td{{padding:10px 12px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}}th{{color:#9fb0c7;background:var(--panel2);white-space:nowrap}}tbody tr:last-child td{{border-bottom:0}}code{{color:#91c5ff}}.data-note{{margin-top:16px;padding:12px 14px;border-left:3px solid var(--warn);border-radius:0 10px 10px 0;background:#231d16;color:#e6c28f}}details.evidence{{margin-top:18px;border:1px solid var(--line);border-radius:12px;background:#101824}}details.evidence summary{{cursor:pointer;padding:12px 14px;color:#a9bad0;font-weight:700;list-style:none}}details.evidence summary::-webkit-details-marker{{display:none}}details.evidence[open] summary{{border-bottom:1px solid var(--line)}}details.evidence .table-wrap{{margin:0;border:0;border-radius:0}}.assessment-table td:last-child{{font-weight:700;color:#91c5ff}}.monitoring{{margin-top:20px;padding:18px;border:1px solid var(--line);border-radius:14px;background:#101824}}.monitoring h3{{margin-top:0}}.sources{{margin-top:26px;border:1px solid var(--line);border-radius:20px;background:var(--panel2)}}.sources>summary{{cursor:pointer;padding:22px 26px;font-size:20px;font-weight:700;list-style:none}}.sources>summary::-webkit-details-marker{{display:none}}.sources[open]>summary{{border-bottom:1px solid var(--line)}}.sources ul{{padding:12px 26px 24px;margin:0;list-style:none}}.sources li{{display:grid;grid-template-columns:150px minmax(0,1fr) 90px;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)}}.sources span,.sources small{{color:var(--muted)}}.sources small{{grid-column:2/4}}.sources em{{font-style:normal;text-align:right}}.sources .ok em{{color:var(--good)}}.sources .missing em,.sources .failed em{{color:var(--warn)}}@media(max-width:700px){{main{{padding:20px 14px}}section{{grid-template-columns:1fr;padding:20px}}.section-index{{display:none}}.coverage{{grid-template-columns:1fr}}.sources li{{grid-template-columns:1fr}}.sources small{{grid-column:auto}}}}
        </style></head><body><main><header><div class=\"eyebrow\">CROSS-BORDER INTELLIGENCE REPORT</div><h1>{html.escape(skill['title'])}</h1><div class=\"identity\">{identity_html}</div><div class=\"meta\"><span>生成时间：{html.escape(generated_at)}</span><span class=\"quality\">{quality_label}</span></div><div class=\"summary\">{html.escape(analysis['summary'])}</div><div class=\"coverage\"><div><span>来源覆盖</span><strong>{source_successful}/{source_total}</strong></div><div><span>可追溯证据</span><strong>{evidence_count} 条</strong></div><div><span>有效来源</span><strong>{html.escape(provider_text)}</strong></div></div></header>{''.join(section_html)}<details class=\"sources\"><summary>数据来源与限制</summary><ul>{source_html}</ul></details></main></body></html>"""

    @staticmethod
    def _provider_report_rows(provider: str, data: Any) -> List[Dict[str, Any]]:
        if provider != "Keepa":
            return flatten_rows(data)
        return [{(f"{row['指标']}.{key}" if row.get("指标") and key not in {"asin", "title", "brand", "parentAsin"} else key): value
                 for key, value in row.items()} for row in keepa_product_rows(data)]

    async def build_artifacts(self, run_id: str, skill: Dict[str, Any], raw: Dict[str, Any], sources: List[Dict[str, Any]], coverage: Dict[str, Any]) -> tuple[List[Dict[str, Any]], str, Dict[str, Any]]:
        self.run_path(run_id)
        run_dir = self.media_storage.directory("reports") / run_id
        run_dir.mkdir(parents=True, exist_ok=True)
        spec = self.skill_spec(skill)
        generated_at = now_iso()
        source_quality = self._quality_status(sources)
        (run_dir / "raw.json").write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if skill.get("slug") == seller_brief_report.SLUG:
            return await seller_brief_report.build_artifacts(run_dir, skill, raw, sources, coverage, generated_at, self.ai_summary)
        normalized_data: Dict[str, Any] = {}
        is_ali1688_match = skill.get("slug") == ALI1688_IMAGE_MATCH_SLUG
        if is_ali1688_match:
            normalized_data = dict(raw.get("comparison") or {})
            rows = [
                {"display_index": row.get("display_index") or index, "call_id": "dual_match", "source": "Sorftime", "operation": "image+name", **row}
                for index, row in enumerate(normalized_data.get("candidates", []), start=1)
            ]
            evidence = self._evidence_from_rows(rows)
        elif spec.get("report_profile") == "trend":
            normalized_data = self._normalize_trend_data(raw, sources)
            rows = self._trend_rows(normalized_data, sources)
            evidence = self._evidence_from_normalized_rows(rows)
            represented_calls = {str(row.get("call_id") or "") for row in rows}
            source_by_call = {item["call_id"]: item for item in sources}
            fallback_rows: List[Dict[str, Any]] = []
            for call_id, data in raw.get("calls", {}).items():
                source = source_by_call.get(call_id, {})
                if source.get("status") != "ok" or call_id in represented_calls:
                    continue
                for row in self._provider_report_rows(source.get("provider", ""), data):
                    fallback_rows.append({"call_id": call_id, "source": source.get("provider", ""), "operation": source.get("operation", ""), **row})
            if fallback_rows:
                fallback_evidence = self._evidence_from_rows(fallback_rows, max(0, 600 - len(evidence)))
                for index, item in enumerate(fallback_evidence, start=len(evidence) + 1):
                    item["id"] = f"E{index:04d}"
                rows.extend(fallback_rows)
                evidence.extend(fallback_evidence)
            normalized_data["rows"] = rows[:500]
        else:
            rows = []
            source_by_call = {item["call_id"]: item for item in sources}
            for call_id, data in raw.get("calls", {}).items():
                source = source_by_call.get(call_id, {})
                if source.get("status") != "ok":
                    continue
                for row in self._provider_report_rows(source.get("provider", ""), data):
                    rows.append({"call_id": call_id, "source": source.get("provider", ""), "operation": source.get("operation", ""), **row})
            evidence = self._evidence_from_rows(rows)
            normalized_data = {"rows": rows[:500]}
        delivery_gate = self._delivery_assessment(skill, rows, evidence, normalized_data, source_quality)
        delivery_gate["verification_mode"] = "mock" if os.getenv("CROSS_BORDER_MOCK") == "1" else "live"
        delivery_gate["catalog_verified"] = bool(delivery_gate.get("passed") and delivery_gate["verification_mode"] == "live")
        quality_status = str(delivery_gate["quality_status"])
        enhancement_gaps = [*self._enhancement_gaps(sources), *delivery_gate.get("gaps", [])]
        unique_gaps: List[Dict[str, Any]] = []
        seen_gaps: set[tuple[str, str, str]] = set()
        for gap in enhancement_gaps:
            key = (str(gap.get("provider", "")), str(gap.get("operation", "")), str(gap.get("reason", "")))
            if key in seen_gaps:
                continue
            seen_gaps.add(key)
            unique_gaps.append(gap)
        enhancement_gaps = unique_gaps
        missing_sections = self._missing_sections(spec, sources)
        user_intent = str(raw.get("input", {}).get("raw") or "")
        legacy_note = str(raw.get("parameters", {}).get("note") or "").strip()
        if legacy_note and legacy_note not in user_intent:
            user_intent = f"{user_intent}\n补充要求：{legacy_note}".strip()
        analysis = self._ali1688_analysis(normalized_data) if is_ali1688_match else await self._generate_analysis(skill, spec, evidence, sources, normalized_data, user_intent)
        if quality_status == "no_result":
            analysis = {
                "summary": f"本次未形成可交付结果：{delivery_gate.get('reason') or '数据不足'}。请按缺口建议补充接口或调整输入后重试。",
                "summary_evidence_ids": [],
                "sections": [{
                    "title": "结果与补充建议",
                    "paragraphs": [str(delivery_gate.get("reason") or "没有取得有效业务数据。")],
                    "bullets": [str(item.get("suggestion") or item.get("reason")) for item in enhancement_gaps],
                    "evidence_ids": [],
                }],
            }
        analysis = self._enrich_analysis(
            skill,
            spec,
            raw,
            normalized_data,
            sources,
            evidence,
            generated_at,
            quality_status,
            analysis,
        )
        result = {
            "skill": skill["title"],
            "skill_slug": skill["slug"],
            "generated_at": generated_at,
            "report_profile": spec.get("report_profile"),
            "quality_status": quality_status,
            "coverage": coverage,
            "missing_sections": missing_sections,
            "enhancement_gaps": enhancement_gaps,
            "delivery_gate": delivery_gate,
            "sources": sources,
            "analysis": analysis,
            "evidence": evidence,
            "normalized_data": normalized_data,
            "user_intent": user_intent,
            "rows": rows,
        }
        (run_dir / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        headers: List[str] = []
        for row in rows:
            for key in row:
                if key not in headers:
                    headers.append(key)
        with (run_dir / "result.csv").open("w", newline="", encoding="utf-8-sig") as handle:
            writer = csv.DictWriter(handle, fieldnames=headers or ["source"], extrasaction="ignore")
            writer.writeheader()
            writer.writerows(rows)
        audit = {
            "checked_at": generated_at,
            "quality_status": quality_status,
            "coverage": coverage,
            "missing_sections": missing_sections,
            "wrong_or_stale": [
                *normalized_data.get("conflicts", []),
                *normalized_data.get("excluded_values", []),
            ],
            "blank_or_unverified": [
                {"call_id": item["call_id"], "provider": item["provider"], "operation": item["operation"], "reason": item.get("error", "未获取")}
                for item in sources if item["status"] != "ok"
            ],
            "skills_used_or_needed": [
                {"call_id": item["call_id"], "provider": item["provider"], "operation": item["operation"], "status": item["status"]}
                for item in sources
            ],
            "enhancement_gaps": enhancement_gaps,
            "delivery_gate": delivery_gate,
            "sources": sources,
        }
        if is_ali1688_match:
            audit["low_price_filter"] = normalized_data.get("low_price_filter", {"enabled": False})
            audit["verification_audit"] = normalized_data.get("verification_audit", [])
            audit["history_revalidation"] = normalized_data.get("history_revalidation", [])
        (run_dir / "audit.json").write_text(json.dumps(audit, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        markdown = (
            self._render_ali1688_markdown(skill, generated_at, quality_status, normalized_data, sources)
            if is_ali1688_match else
            self._render_markdown(skill, generated_at, quality_status, analysis, evidence, sources)
        )
        (run_dir / "report.md").write_text(markdown, encoding="utf-8")
        report_html = (
            self._render_ali1688_html(skill, generated_at, quality_status, normalized_data, sources)
            if is_ali1688_match else
            self._render_html(skill, generated_at, quality_status, analysis, evidence, sources)
        )
        (run_dir / "report.html").write_text(report_html, encoding="utf-8")
        artifacts = [
            {"name": "report.html", "label": "HTML 报告", "type": "html"},
            {"name": "report.md", "label": "Markdown", "type": "markdown"},
            {"name": "result.json", "label": "结构化结果", "type": "json"},
            {"name": "result.csv", "label": "数据表", "type": "csv"},
            {"name": "audit.json", "label": "来源审计", "type": "json"},
            {"name": "raw.json", "label": "原始数据", "type": "json"},
        ]
        if "xlsx" in spec.get("artifacts", []):
            try:
                from openpyxl import Workbook

                workbook = Workbook()
                summary_sheet = workbook.active
                summary_sheet.title = "报告"
                summary_sheet.append([skill["title"]])
                summary_sheet.append([analysis["summary"]])
                for section in analysis["sections"]:
                    summary_sheet.append([])
                    summary_sheet.append([section["title"]])
                    for paragraph in section.get("paragraphs", []):
                        summary_sheet.append([paragraph])
                    for bullet in section.get("bullets", []):
                        summary_sheet.append([f"• {bullet}"])
                evidence_sheet = workbook.create_sheet("证据")
                evidence_headers = ["id", "call_id", "source", "operation", "row", "field", "value"]
                evidence_sheet.append(evidence_headers)
                for item in evidence:
                    evidence_sheet.append([str(item.get(key, "")) for key in evidence_headers])
                source_sheet = workbook.create_sheet("来源")
                source_headers = ["call_id", "provider", "operation", "required", "transport", "fetched_at", "status", "error"]
                source_sheet.append(source_headers)
                for item in sources:
                    source_sheet.append([str(item.get(key, "")) for key in source_headers])
                workbook.save(run_dir / "report.xlsx")
                artifacts.append({"name": "report.xlsx", "label": "Excel", "type": "xlsx"})
            except Exception:
                pass
        return artifacts, analysis["summary"], {
            "evidence": evidence[:100],
            "missing_sections": missing_sections,
            "normalized_data": normalized_data,
            "quality_status": quality_status,
            "delivery_gate": delivery_gate,
            "enhancement_gaps": enhancement_gaps,
        }

    def history(self) -> List[Dict[str, Any]]:
        records = []
        for path in self.runs_dir.glob("*/run.json"):
            try:
                records.append(json.loads(path.read_text(encoding="utf-8-sig")))
            except Exception:
                continue
        return sorted(records, key=lambda item: item.get("created_at", ""), reverse=True)


def register_cross_border(
    app: FastAPI,
    base_dir: str | Path,
    read_env: Callable[[str], str],
    update_env: Callable[[Dict[str, str]], None],
    mask_secret: Callable[[str], str],
    ai_summary: Optional[Callable[[str], Awaitable[str]]] = None,
    ai_vision: Optional[Callable[..., Awaitable[str]]] = None,
) -> CrossBorderRuntime:
    runtime = CrossBorderRuntime(Path(base_dir), read_env, update_env, mask_secret, ai_summary, ai_vision)
    router = APIRouter(prefix="/api/cross-border", tags=["cross-border"])

    @router.get("/skills")
    async def list_skills() -> Dict[str, Any]:
        await runtime.ensure_mcp_discovery()
        public_skills = [runtime.public_skill(item) for item in runtime.catalog]
        state_counts = {
            state: sum(item.get("delivery_state") == state for item in public_skills)
            for state in ("available", "configured_unverified", "blocked", "pending")
        }
        integrated = sum(bool(item.get("integrated")) for item in public_skills)
        categories = ["选品与开发", "产品视觉", "产品运营", "营销广告", "数据分析", "通用/热点"]
        counts = {
            category: sum(1 for item in public_skills if item.get("delivery_state") == "available" and category in [item["primary_category"], *item["secondary_categories"]])
            for category in categories
        }
        return {
            "version": "2026.09.12",
            "total": len(runtime.catalog),
            "integrated": integrated,
            "available": state_counts["available"],
            "configured_unverified": state_counts["configured_unverified"],
            "blocked": state_counts["blocked"],
            "pending": state_counts["pending"],
            "runnable_verified": state_counts["available"],
            "category_counts": counts,
            "skills": public_skills,
        }

    @router.get("/skills/{slug}")
    async def skill_detail(slug: str) -> Dict[str, Any]:
        item = runtime.by_slug.get(slug)
        if not item:
            raise HTTPException(404, "技能不存在")
        return runtime.public_skill(item)

    @router.get("/providers")
    async def providers() -> Dict[str, Any]:
        await runtime.ensure_mcp_discovery()
        return {"providers": [runtime.public_provider(provider_id) for provider_id in ACTIVE_PROVIDER_IDS]}

    @router.put("/providers")
    async def save_provider(payload: CrossBorderProviderUpdate) -> Dict[str, Any]:
        if payload.provider.strip().lower() not in ACTIVE_PROVIDER_IDS:
            raise HTTPException(404, "该供应商已从跨境 API 配置中移除")
        return runtime.save_provider(payload)

    @router.post("/providers/{provider_id}/test")
    async def test_provider(provider_id: str) -> Dict[str, Any]:
        provider_id = provider_id.lower()
        if provider_id not in ACTIVE_PROVIDER_IDS:
            raise HTTPException(404, "未知跨境数据供应商")
        if not runtime.provider_ready(provider_id):
            raise HTTPException(400, "配置不完整")
        mode = runtime.provider_transport(provider_id)
        if mode in {"auto", "mcp"} and runtime.mcp_configured(provider_id):
            try:
                tools = await runtime.refresh_mcp_tools(provider_id)
                return {"ok": True, "provider": provider_id, "mode": "mcp", "tool_count": len(tools), "message": f"MCP 连接成功，发现 {len(tools)} 个工具。"}
            except Exception as exc:
                if mode == "auto" and runtime.api_configured(provider_id):
                    return {"ok": True, "provider": provider_id, "mode": "api-fallback", "warning": str(exc), "message": "MCP 暂不可用，API 兜底配置可用。"}
                raise HTTPException(502, str(exc)) from exc
        return {"ok": True, "provider": provider_id, "mode": "api", "message": "API 配置格式检查通过；首次真实运行时验证额度。"}

    @router.post("/runs")
    async def create_run(payload: CrossBorderRunRequest) -> Dict[str, Any]:
        return await runtime.create_run(payload)

    @router.get("/runs/{run_id}")
    async def get_run(run_id: str) -> Dict[str, Any]:
        return runtime.read_run(run_id)

    @router.post("/runs/{run_id}/cancel")
    async def cancel_run(run_id: str) -> Dict[str, Any]:
        record = runtime.read_run(run_id)
        if record["status"] not in {"queued", "running"}:
            return record
        runtime.cancelled.add(run_id)
        task = runtime.tasks.get(run_id)
        if task:
            task.cancel()
        return runtime.update_run(run_id, stage="正在取消")

    @router.get("/history")
    async def history() -> Dict[str, Any]:
        return {"runs": runtime.history()}

    @router.get("/image-proxy")
    async def image_proxy(url: str) -> Response:
        current_url = str(url or "").strip()
        if len(current_url) > 4096 or not report_image_url_allowed(current_url):
            raise HTTPException(400, "不支持的报告图片地址")
        headers = {
            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            "Referer": "https://detail.1688.com/",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128 Safari/537.36",
        }
        try:
            timeout = httpx.Timeout(20.0, connect=10.0)
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=False, trust_env=False) as client:
                response: Optional[httpx.Response] = None
                for _ in range(4):
                    if not report_image_url_allowed(current_url):
                        raise HTTPException(400, "不支持的报告图片跳转地址")
                    response = await client.get(current_url, headers=headers)
                    if response.status_code not in {301, 302, 303, 307, 308}:
                        break
                    location = response.headers.get("location")
                    if not location:
                        raise HTTPException(502, "报告图片跳转地址无效")
                    current_url = urllib.parse.urljoin(current_url, location)
                if response is None or response.status_code in {301, 302, 303, 307, 308}:
                    raise HTTPException(502, "报告图片跳转次数过多")
                response.raise_for_status()
        except HTTPException:
            raise
        except (httpx.HTTPError, ValueError) as exc:
            raise HTTPException(502, "报告图片读取失败，请稍后重试") from exc
        content_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        if not content_type.startswith("image/"):
            raise HTTPException(502, "上游返回的内容不是图片")
        if not response.content or len(response.content) > REPORT_IMAGE_MAX_BYTES:
            raise HTTPException(502, "报告图片为空或文件过大")
        return Response(
            content=response.content,
            media_type=content_type,
            headers={"Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"},
        )

    @router.delete("/history/{run_id}")
    async def delete_history(run_id: str) -> Dict[str, Any]:
        record = runtime.read_run(run_id)
        if record["status"] in {"queued", "running"}:
            raise HTTPException(409, "请先取消正在运行的任务")
        run_dir = runtime.run_path(run_id)
        names = {item["name"] for item in record.get("artifacts", [])}
        for directory in (run_dir, runtime.media_storage.directory("reports") / run_id):
            if directory.exists():
                names.update(path.relative_to(directory).as_posix() for path in directory.rglob("*") if path.is_file() and path.name != "run.json")
        for name in names:
            await asyncio.to_thread(runtime.media_storage.trash_file, f"/api/cross-border/artifacts/{run_id}/{name}", (run_dir / "run.json",))
        (run_dir / "run.json").unlink(missing_ok=True)
        for path in sorted(run_dir.rglob("*"), reverse=True):
            if path.is_dir() and not any(path.iterdir()):
                path.rmdir()
        if not any(run_dir.iterdir()):
            run_dir.rmdir()
        return {"ok": True}

    @router.get("/artifacts/{run_id}/{name}")
    async def artifact(run_id: str, name: str, preview: bool = False) -> FileResponse:
        if not re.fullmatch(r"[A-Za-z0-9._-]+", name):
            raise HTTPException(400, "无效文件名")
        runtime.run_path(run_id)
        path = runtime.media_storage.resolve(f"/api/cross-border/artifacts/{run_id}/{name}")
        if not path or not path.exists():
            raise HTTPException(404, "结果文件不存在")
        disposition = "inline" if preview and path.suffix.lower() == ".html" else "attachment"
        return FileResponse(path, filename=path.name if disposition == "attachment" else None, content_disposition_type=disposition)

    app.include_router(router)
    return runtime
