"""Readable Keepa evidence; original provider payloads remain in raw.json.

CSV semantics: https://keepa.com/api-docs/product-object.html
"""
from datetime import datetime, timezone


def product_rows(payload):
    if not isinstance(payload, dict):
        return []
    if isinstance(payload.get('data'), dict):
        payload = payload['data']
    products = payload.get('products')
    if not isinstance(products, list):
        return []
    rows = []
    currencies = {1: 'USD', 2: 'GBP', 3: 'EUR', 4: 'EUR', 5: 'JPY', 6: 'CAD', 8: 'EUR', 9: 'EUR', 10: 'INR', 11: 'MXN'}
    # index, label, divisor, stride; shipping types have three entries per point.
    for product in products:
        if not isinstance(product, dict) or not product.get('asin') or product.get('productType') == 4:
            continue
        domain = product.get('domainId', 1)
        currency = currencies.get(domain, 'local currency')
        price_divisor = 1 if domain == 5 else 100
        identity = {key: product[key] for key in ('asin', 'title', 'brand', 'parentAsin') if product.get(key)}
        csv = product.get('csv') or []
        definitions = [(0, 'Amazon价格', price_divisor, 2), (1, '新品价格', price_divisor, 2),
                       (3, 'BSR排名', 1, 2), (11, '新品卖家数', 1, 2),
                       (16, '评分', 10, 2), (17, '评论数', 1, 2), (18, 'Buy Box含运费价格', price_divisor, 3)]
        histories = []
        for index, label, divisor, step in definitions:
            series = csv[index] if len(csv) > index and isinstance(csv[index], list) else []
            points = []
            for offset in range(0, len(series) - step + 1, step):
                stamp, value = series[offset:offset + 2]
                if not isinstance(stamp, (int, float)) or not isinstance(value, (int, float)) or stamp < 0 or value < 0:
                    continue
                if index == 3 and value == 0:
                    continue
                if step == 3:
                    shipping = series[offset + 2]
                    if not isinstance(shipping, (int, float)) or shipping < 0:
                        continue
                    value += shipping
                points.append((datetime.fromtimestamp((stamp + 21564000) * 60, timezone.utc).isoformat(), round(value / divisor, 2), offset))
            if not points:
                continue
            points.sort()
            values = [point[1] for point in points]
            histories.append({**identity, '指标': label, '单位': currency if index in {0, 1, 18} else ('名次' if index == 3 else '个' if index in {11, 17} else '分'),
                              '窗口首条': points[0][0], '最新有效时间': points[-1][0],
                              '首次有效值': points[0][1], '最新有效值': points[-1][1],
                              '窗口最低': min(values), '窗口最高': max(values), '有效变更记录数': len(points),
                              'raw_path': f'products[{products.index(product)}].csv[{index}]',
                              '说明': '统计有效变更记录，不等于每日采样；负值为无有效报价，已排除。'})
        rows.extend(histories)
        summary = {**identity, '币种': currency}
        stats = product.get('stats') or {}
        current = stats.get('current') or []
        for index, label, divisor, _ in definitions:
            if len(current) > index and isinstance(current[index], (int, float)) and current[index] >= 0:
                summary['当前' + label] = round(current[index] / divisor, 2)
        if isinstance(product.get('monthlySold'), (int, float)) and product['monthlySold'] >= 0:
            summary['Amazon近月购买量标记'] = product['monthlySold']
            summary['购买量说明'] = 'Amazon页面购买量标记，不等于精确销量。'
        rows.append(summary)
    return rows
