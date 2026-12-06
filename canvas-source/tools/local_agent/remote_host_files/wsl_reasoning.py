"""Advertise only ordinary effort options supported by the guest and its endpoint."""
from ..runtime import DEFAULT_CHAT_MODEL, reasoning_capabilities


def catalog(transport, provider):
    declared = provider.get('reasoning_efforts', {})
    direct = provider.get('apimart_pricing') is True
    if not direct and not declared:
        return {}
    native = transport.request('model/list', {'includeHidden':True}, timeout=12)['data']
    result = {}
    for row in native:
        model = row.get('model')
        if model not in provider['models'] or model not in reasoning_capabilities():
            continue
        custom = declared.get(model)
        if custom is None and not direct:
            continue
        supported = [opt.get('reasoningEffort') for opt in row.get('supportedReasoningEfforts', [])]
        options = [level for level in reasoning_capabilities()[model]['options'] if level in supported
                   and (custom is None or level in custom['options'])]
        default = row.get('defaultReasoningEffort') if custom is None else custom['default']
        if model == DEFAULT_CHAT_MODEL and 'high' in options:
            default = 'high'
        if options and default in options:
            result[model] = {'options':options,'default':default}
    return result


def selection(data, prior, saved, model, profile):
    catalog = profile.get('reasoning_models', {})
    options = catalog.get(model, {}).get('options', [])
    if prior:
        if prior.get('effort') is not None and prior['effort'] not in options:
            raise ValueError('原提交的 WSL 思考强度已不可用。')
        return prior.get('selected_effort'), prior.get('effort')
    if 'wsl_reasoning_effort' in data:
        choice = data['wsl_reasoning_effort']
        if choice is not None and (not isinstance(choice,str) or choice not in options):
            raise ValueError('当前 WSL 模型不支持此思考强度，请重新选择。')
    else:
        choice = saved.get('reasoning_effort')
        if choice not in options:
            choice = None
    return choice, choice or catalog.get(model, {}).get('default')
