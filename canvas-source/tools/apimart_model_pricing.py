"""Public APIMart display prices; independent of provider credentials and billing."""
from copy import deepcopy
from datetime import datetime, timezone
import math
import threading
import time

import httpx


SOURCE_URL = "https://apimart.ai/api/pricing/models/all"
CACHE_TTL_SECONDS = 300
FAILURE_TTL_SECONDS = 30
_lock = threading.Lock()
_next_fetch_at = 0.0
_cached = {
    "source_name": "APIMart",
    "source_url": SOURCE_URL,
    "fetched_at": None,
    "stale": True,
    "pricing_basis": "public_discounted_input_base_tier",
    "models": {},
}


def _number(value):
    if type(value) not in (int, float):
        return None
    try:
        value = float(value)
    except (OverflowError, ValueError):
        return None
    return value if math.isfinite(value) and value >= 0 else None


def _parse_models(payload):
    if not isinstance(payload, dict) or payload.get("success") is not True:
        raise ValueError("Invalid APIMart pricing response")
    data = payload.get("data")
    groups = data.get("models") if isinstance(data, dict) else None
    rows = groups.get("llm") if isinstance(groups, dict) else None
    if not isinstance(rows, list):
        raise ValueError("Missing APIMart LLM pricing list")
    models = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        model_id = row.get("id")
        price = _number(row.get("input_price_per_1m_after_discount"))
        if not isinstance(model_id, str) or not model_id.strip() or price is None:
            continue
        credits = _number(price * 10)
        if credits is None:
            continue
        pricing = row.get("pricing")
        pricing = pricing if isinstance(pricing, dict) else {}
        tiers = pricing.get("tiers")
        tiers = tiers if isinstance(tiers, list) else []
        tier_count = _number(pricing.get("tier_count"))
        first_tier = tiers[0] if tiers and isinstance(tiers[0], dict) else {}
        limit = first_tier.get("up_to_input_tokens")
        limit = limit if type(limit) is int and limit > 0 else None
        time_pricing = pricing.get("time_pricing") or row.get("time_pricing")
        models[model_id] = {
            "input_credits_per_million": credits,
            "tiered": len(tiers) > 1 or (tier_count is not None and tier_count > 1),
            "time_based": isinstance(time_pricing, dict) and bool(time_pricing),
            "base_tier_up_to_input_tokens": limit,
        }
    return models


def get_model_pricing():
    """Return display metadata, retaining a dated last success on refresh failure."""
    global _next_fetch_at
    with _lock:
        if time.monotonic() < _next_fetch_at:
            return deepcopy(_cached)
        try:
            response = httpx.get(
                SOURCE_URL, headers={"Accept": "application/json"},
                timeout=8.0, follow_redirects=False,
            )
            response.raise_for_status()
            models = _parse_models(response.json())
        except (httpx.HTTPError, ValueError):
            _cached["stale"] = True
            _next_fetch_at = time.monotonic() + FAILURE_TTL_SECONDS
        else:
            _cached.update(
                models=models,
                fetched_at=datetime.now(timezone.utc).isoformat(),
                stale=False,
            )
            _next_fetch_at = time.monotonic() + CACHE_TTL_SECONDS
        return deepcopy(_cached)
