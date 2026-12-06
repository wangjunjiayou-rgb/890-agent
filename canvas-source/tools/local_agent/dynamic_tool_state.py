"""Private V4 tool-state receipts; native digests remain opaque to Python."""
import json
import re


UNSET = object()
MAX_TOOLS = 64
MAX_BYTES = 256 * 1024


class ToolsStateError(RuntimeError):
    def __init__(self):
        super().__init__('原生工具清单尚未得到有效确认，未提交新的执行回合。')


def _json_value(value):
    if type(value) is dict:
        if any(type(key) is not str for key in value):
            raise ValueError()
        return {key: _json_value(item) for key, item in value.items()}
    if type(value) is list:
        return [_json_value(item) for item in value]
    if value is None or type(value) in (str, bool, int, float):
        return value
    raise ValueError()


def _encoded(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False,
                      allow_nan=False, separators=(',', ':')).encode('utf-8')


def normalize_tools(value):
    """Keep exact JSON types/order; omit only the native false default."""
    try:
        if type(value) is not list:
            raise ValueError()
        count = 0

        def function(tool):
            nonlocal count
            required = {'type', 'name', 'description', 'inputSchema'}
            if (type(tool) is not dict or not required <= set(tool)
                    or set(tool) - required - {'deferLoading'} or tool['type'] != 'function'
                    or type(tool['name']) is not str or type(tool['description']) is not str
                    or 'deferLoading' in tool and type(tool['deferLoading']) is not bool):
                raise ValueError()
            count += 1
            if count > MAX_TOOLS:
                raise ValueError()
            result = {key: _json_value(tool[key]) for key in required}
            if tool.get('deferLoading', False):
                result['deferLoading'] = True
            return result

        result = []
        for tool in value:
            if type(tool) is dict and tool.get('type') == 'namespace':
                if (set(tool) != {'type', 'name', 'description', 'tools'}
                        or type(tool['name']) is not str or type(tool['description']) is not str
                        or type(tool['tools']) is not list):
                    raise ValueError()
                result.append({'type': 'namespace', 'name': tool['name'],
                               'description': tool['description'],
                               'tools': [function(item) for item in tool['tools']]})
            else:
                result.append(function(tool))
        if len(_encoded(result)) > MAX_BYTES:
            raise ValueError()
        return result
    except (ValueError, TypeError, KeyError, UnicodeError, RecursionError, OverflowError):
        raise ToolsStateError() from None


def tools_equal(first, second):
    # JSON equality alone equates True with 1, and 1 with 1.0. The receipt must
    # preserve those schema values, while object insertion order is irrelevant.
    return _encoded(normalize_tools(first)) == _encoded(normalize_tools(second))


def normalize_expected_state(value):
    if (type(value) is not dict or set(value) != {'revision', 'digest'}
            or type(value['revision']) is not int or not 0 <= value['revision'] < 2**64
            or type(value['digest']) is not str
            or re.fullmatch(r'[0-9a-f]{64}', value['digest']) is None):
        raise ToolsStateError()
    return {'revision': value['revision'], 'digest': value['digest']}


def read_state(response, *, thread_id=None, expected_tools=UNSET):
    """Validate a native top-level receipt without starting or resuming work."""
    try:
        if type(response) is not dict or type(response.get('thread')) is not dict:
            raise ValueError()
        identity = response['thread'].get('id')
        if (type(identity) is not str or not identity
                or thread_id is not None and identity != thread_id):
            raise ValueError()
        state = response.get('dynamicToolsState')
        if type(state) is not dict or set(state) != {'revision', 'digest', 'tools'}:
            raise ValueError()
        identity = normalize_expected_state({key: state[key] for key in ('revision', 'digest')})
        tools = normalize_tools(state['tools'])
        if expected_tools is not UNSET and not tools_equal(tools, expected_tools):
            raise ValueError()
        return {**identity, 'tools': tools}
    except (ValueError, TypeError, KeyError, UnicodeError, RecursionError, OverflowError):
        raise ToolsStateError() from None
