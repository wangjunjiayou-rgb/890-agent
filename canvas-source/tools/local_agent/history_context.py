"""Encode historical data without creating current native tool mentions."""
import json


def history_json(value):
    # Native scans every Text input for '$', including JSON context wrappers.
    # JSON decoding still recovers the original data, including literal escapes.
    return json.dumps(value, ensure_ascii=False).replace('$', r'\u0024')
