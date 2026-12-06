"""Pure, bounded Responses/Chat conversion for direct function-tool models.

Chat is requested non-streaming; SSE is emitted only after its complete result.
No network, credentials, provider routing, or persistence belongs in this module.
"""
from copy import deepcopy
import json


class AdapterError(ValueError):
    pass


def _require(condition, message):
    if not condition:
        raise AdapterError(message)


def _string(value, field, *, empty=False):
    _require(isinstance(value, str) and (empty or bool(value)), f"Invalid {field}")
    return value


def _keys(value, allowed, field):
    _require(isinstance(value, dict), f"Invalid {field}")
    _require(not (value.keys() - allowed), f"Unsupported {field} fields")


def _content(value, *, images=False):
    if isinstance(value, str):
        return value
    _require(isinstance(value, list), "Unsupported message content")
    parts = []
    for part in value:
        _require(isinstance(part, dict), "Invalid content part")
        kind = part.get("type")
        if kind in ("input_text", "output_text"):
            _keys(part, {"type", "text", "annotations", "logprobs"}, "text content")
            _require(not part.get("annotations") and not part.get("logprobs"), "Unsupported annotated input text")
            parts.append({"type": "text", "text": _string(part.get("text"), "text", empty=True)})
        elif kind == "input_image":
            _require(images, "Images are supported only in user messages")
            _keys(part, {"type", "image_url", "detail"}, "image content")
            image = {"url": _string(part.get("image_url"), "image_url")}
            if part.get("detail") is not None:
                _require(part["detail"] in ("auto", "low", "high"), "Unsupported image detail")
                image["detail"] = part["detail"]
            parts.append({"type": "image_url", "image_url": image})
        else:
            raise AdapterError("Unsupported content part type")
    if all(part["type"] == "text" for part in parts):
        return "".join(part["text"] for part in parts)
    return parts


def _messages(items):
    if isinstance(items, str):
        return [{"role": "user", "content": items}]
    _require(isinstance(items, list), "Input must be a full Responses history")
    messages, pending, seen = [], set(), set()
    reasoning = None
    for item in items:
        _require(isinstance(item, dict), "Invalid input item")
        kind = item.get("type", "message" if "role" in item else None)
        common = {"type", "id", "status"}
        if kind == "reasoning":
            _keys(item, common | {"summary", "content", "encrypted_content"}, "reasoning item")
            # Opaque GPT reasoning and summary-only provider internals cannot be
            # replayed as Chat reasoning or promoted to a visible assistant turn.
            if item.get("encrypted_content"):
                _string(item["encrypted_content"], "encrypted reasoning")
                continue
            summary = item.get("summary")
            if summary is not None:
                _require(isinstance(summary, list), "Invalid reasoning summary")
                for part in summary:
                    _keys(part, {"type", "text"}, "reasoning summary")
                    _require(part.get("type") == "summary_text", "Unsupported reasoning summary")
                    _string(part.get("text"), "reasoning summary text", empty=True)
            parts = item.get("content")
            if not parts and isinstance(summary, list):
                continue
            _require(not pending and reasoning is None, "Unpaired reasoning item")
            _require(isinstance(parts, list) and bool(parts), "Missing replayable reasoning content")
            texts = []
            for part in parts:
                _keys(part, {"type", "text"}, "reasoning content")
                _require(part.get("type") == "reasoning_text", "Unsupported reasoning content")
                texts.append(_string(part.get("text"), "reasoning text", empty=True))
            reasoning = "".join(texts)
        elif kind == "message":
            _keys(item, common | {"role", "content", "phase"}, "message item")
            _require(not pending, "Tool outputs are missing before the next message")
            role = item.get("role")
            _require(role in ("system", "developer", "user", "assistant"), "Unsupported message role")
            _require(reasoning is None or role == "assistant", "Reasoning must precede an assistant turn")
            message = {"role": "system" if role == "developer" else role,
                       "content": _content(item.get("content"), images=role == "user")}
            if reasoning is not None:
                message["reasoning_content"], reasoning = reasoning, None
            messages.append(message)
        elif kind == "function_call":
            _keys(item, common | {"name", "namespace", "arguments", "call_id", "encrypted_function_args"}, "function call")
            _require(not item.get("namespace") and not item.get("encrypted_function_args"), "Only direct plaintext function calls are supported")
            call_id = _string(item.get("call_id"), "call_id")
            _require(call_id not in seen, "Duplicate function call_id")
            call = {"id": call_id, "type": "function", "function": {
                "name": _string(item.get("name"), "function name"),
                "arguments": _string(item.get("arguments"), "function arguments", empty=True),
            }}
            if not messages or messages[-1]["role"] != "assistant":
                _require(not pending, "Interleaved function calls and outputs")
                messages.append({"role": "assistant"})
            if reasoning is not None:
                messages[-1]["reasoning_content"], reasoning = reasoning, None
            # Anthropic rejects an empty text content block beside tool_calls.
            if messages[-1].get("content") in ("", None, []):
                messages[-1].pop("content", None)
            messages[-1].setdefault("tool_calls", []).append(call)
            seen.add(call_id)
            pending.add(call_id)
        elif kind == "function_call_output":
            _keys(item, common | {"call_id", "name", "namespace", "output"}, "function output")
            _require(not item.get("namespace") and reasoning is None, "Unsupported function output association")
            call_id = _string(item.get("call_id"), "output call_id")
            _require(call_id in pending, "Function output has no unmatched call")
            messages.append({"role": "tool", "tool_call_id": call_id, "content": _content(item.get("output"))})
            pending.remove(call_id)
        else:
            raise AdapterError("Unsupported Responses input item type")
    _require(not pending and reasoning is None, "Incomplete function or reasoning history")
    return messages


def to_chat_completions(payload):
    """Convert a full non-lite Responses request without changing its model."""
    _keys(payload, {"model", "instructions", "input", "tools", "tool_choice", "parallel_tool_calls",
                   "reasoning", "store", "stream", "stream_options", "include", "service_tier",
                   "prompt_cache_key", "text", "client_metadata", "access_programs", "previous_response_id",
                   "max_output_tokens", "temperature", "top_p", "metadata", "user"}, "Responses request")
    _require(not payload.get("previous_response_id") and not payload.get("access_programs"), "Only full stateless input histories are supported")
    result = {"model": _string(payload.get("model"), "model"), "stream": False, "messages": []}
    instructions = payload.get("instructions", "")
    _string(instructions, "instructions", empty=True)
    if instructions:
        result["messages"].append({"role": "system", "content": instructions})
    result["messages"].extend(_messages(payload.get("input")))
    _require(bool(result["messages"]), "Empty chat history")
    tools = payload.get("tools")
    if tools is not None:
        _require(isinstance(tools, list), "Only top-level function tools are supported")
        converted = []
        for tool in tools:
            _keys(tool, {"type", "name", "description", "parameters", "strict"}, "tool")
            _require(tool.get("type") == "function", "Only top-level function tools are supported")
            _string(tool.get("name"), "tool name")
            _require(isinstance(tool.get("parameters"), dict), "Invalid function parameters")
            converted.append({"type": "function", "function": deepcopy({key: value for key, value in tool.items() if key != "type"})})
        if converted:
            result["tools"] = converted
    if "tool_choice" in payload:
        choice = payload["tool_choice"]
        if isinstance(choice, dict):
            _keys(choice, {"type", "name"}, "tool choice")
            _require(choice.get("type") == "function", "Unsupported tool choice")
            choice = {"type": "function", "function": {"name": _string(choice.get("name"), "chosen function")}}
        else:
            _require(choice in ("auto", "none", "required"), "Unsupported tool choice")
        if result.get("tools"):
            result["tool_choice"] = choice
        else:
            _require(choice in ("auto", "none"), "Tool choice requires declared tools")
    for key in ("parallel_tool_calls", "store", "service_tier", "prompt_cache_key", "temperature", "top_p", "metadata", "user"):
        if key in payload and payload[key] is not None:
            result[key] = deepcopy(payload[key])
    if "max_output_tokens" in payload:
        result["max_tokens"] = payload["max_output_tokens"]
    reasoning = payload.get("reasoning")
    if reasoning is not None:
        _keys(reasoning, {"effort", "summary"}, "reasoning options")
        _require(reasoning.get("summary") in (None, "auto", "none"), "Explicit reasoning summaries are unsupported")
        if reasoning.get("effort") is not None:
            result["reasoning_effort"] = _string(reasoning["effort"], "reasoning effort")
    text = payload.get("text")
    if text is not None:
        _keys(text, {"format", "verbosity"}, "text options")
        _require(text.get("format") in (None, {"type": "text"}), "Structured text output is unsupported")
        if text.get("verbosity") is not None:
            result["verbosity"] = _string(text["verbosity"], "verbosity")
    # Projection/transport hints have no Chat equivalent. Reasoning is replayed
    # as plaintext reasoning_text; complete Chat results already contain usage.
    includes = payload.get("include", [])
    _require(isinstance(includes, list) and all(value == "reasoning.encrypted_content" for value in includes), "Unsupported response projection")
    options = payload.get("stream_options")
    if options is not None:
        _keys(options, {"include_usage", "reasoning_summary_delivery"}, "stream options")
        _require(options.get("reasoning_summary_delivery") in (None, "sequential_cutoff"), "Unsupported reasoning delivery")
    return result


def from_chat_completions(completion):
    """Build a Responses object only from one completely finished Chat choice."""
    _require(isinstance(completion, dict), "Invalid Chat completion")
    choices = completion.get("choices")
    _require(isinstance(choices, list) and len(choices) == 1 and isinstance(choices[0], dict), "Expected exactly one Chat choice")
    choice = choices[0]
    _require(choice.get("finish_reason") in ("stop", "tool_calls"), "Chat completion did not finish normally")
    message = choice.get("message")
    _keys(message, {"role", "content", "tool_calls", "reasoning_content", "refusal", "annotations"}, "Chat message")
    _require(message.get("role") == "assistant", "Expected assistant Chat message")
    _require(not message.get("refusal") and not message.get("annotations"), "Unsupported Chat refusal or annotations")
    identifier = _string(completion.get("id"), "completion id")
    created = completion.get("created")
    _require(type(created) is int and created >= 0, "Invalid completion timestamp")
    output = []
    reasoning = message.get("reasoning_content")
    if reasoning is not None:
        _string(reasoning, "reasoning_content", empty=True)
        if reasoning:
            output.append({"id": "rs_" + identifier, "type": "reasoning", "summary": [],
                           "content": [{"type": "reasoning_text", "text": reasoning}], "encrypted_content": None})
    content = message.get("content")
    _require(content is None or isinstance(content, str), "Unsupported Chat output content")
    if content:
        output.append({"id": "msg_" + identifier, "type": "message", "role": "assistant", "status": "completed",
                       "content": [{"type": "output_text", "text": content, "annotations": []}]})
    calls = message.get("tool_calls") or []
    _require(isinstance(calls, list), "Invalid Chat tool_calls")
    seen = set()
    for call in calls:
        _keys(call, {"id", "type", "function"}, "Chat tool call")
        _require(call.get("type") == "function", "Unsupported Chat tool type")
        function = call.get("function")
        _keys(function, {"name", "arguments"}, "Chat function")
        call_id = _string(call.get("id"), "Chat call id")
        _require(call_id not in seen, "Duplicate Chat tool call id")
        seen.add(call_id)
        output.append({"id": "fc_" + call_id, "type": "function_call", "status": "completed", "call_id": call_id,
                       "name": _string(function.get("name"), "Chat function name"),
                       "arguments": _string(function.get("arguments"), "Chat arguments", empty=True)})
    _require(bool(output) and (choice["finish_reason"] != "tool_calls" or bool(calls)), "Empty Chat completion")
    result = {"id": "resp_" + identifier, "object": "response", "created_at": created,
              "status": "completed", "model": _string(completion.get("model"), "completion model"),
              "output": output, "error": None, "incomplete_details": None, "end_turn": not bool(calls), "usage": None}
    usage = completion.get("usage")
    if usage is not None:
        _require(isinstance(usage, dict), "Invalid Chat usage")
        mapped = {}
        for source, target in (("prompt_tokens", "input_tokens"), ("completion_tokens", "output_tokens"), ("total_tokens", "total_tokens")):
            value = usage.get(source)
            _require(type(value) is int and value >= 0, "Invalid Chat token usage")
            mapped[target] = value
        for source, target, keys in (("prompt_tokens_details", "input_tokens_details", ("cached_tokens", "cache_write_tokens")),
                                     ("completion_tokens_details", "output_tokens_details", ("reasoning_tokens",))):
            details = usage.get(source) or {}
            _require(isinstance(details, dict), "Invalid token usage details")
            mapped[target] = {}
            for key in keys:
                value = details.get(key, 0)
                _require(type(value) is int and value >= 0, "Invalid detailed token count")
                mapped[target][key] = value
        result["usage"] = mapped
    return result


def iter_responses_sse(response):
    """Encode one converted response as native-compatible SSE, without delays."""
    sequence = 0

    def event(kind, **data):
        nonlocal sequence
        body = {"type": kind, "sequence_number": sequence, **data}
        sequence += 1
        return ("event: " + kind + "\ndata: " + json.dumps(body, ensure_ascii=False, allow_nan=False) + "\n\n").encode("utf-8")

    initial = {**response, "status": "in_progress", "output": [], "usage": None}
    yield event("response.created", response=initial)
    yield event("response.in_progress", response=initial)
    for index, item in enumerate(response["output"]):
        empty = deepcopy(item)
        if item["type"] == "function_call":
            empty.update(arguments="", status="in_progress")
        else:
            empty["content"] = []
            if item["type"] == "message":
                empty["status"] = "in_progress"
        yield event("response.output_item.added", output_index=index, item=empty)
        fields = {"output_index": index, "item_id": item["id"]}
        if item["type"] == "function_call":
            yield event("response.function_call_arguments.delta", **fields, delta=item["arguments"])
            yield event("response.function_call_arguments.done", **fields, arguments=item["arguments"])
        else:
            for content_index, part in enumerate(item["content"]):
                part_fields = {**fields, "content_index": content_index}
                kind = "output_text" if item["type"] == "message" else "reasoning_text"
                yield event("response.content_part.added", **part_fields, part={**part, "text": ""})
                yield event("response." + kind + ".delta", **part_fields, delta=part["text"])
                yield event("response." + kind + ".done", **part_fields, text=part["text"])
                yield event("response.content_part.done", **part_fields, part=part)
        yield event("response.output_item.done", output_index=index, item=item)
    yield event("response.completed", response=response)
