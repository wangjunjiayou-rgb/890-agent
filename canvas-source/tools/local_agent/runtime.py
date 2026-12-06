"""Small Codex App Server 0.157.1 adapter for an 890-owned runtime home.

This is a trusted-backend API, not a browser RPC proxy or a task executor. Native
Plan mode uses readOnly (write restriction, NOT a Windows read allowlist). Dynamic
tools remain host calls in both modes: the 890 broker MUST check the task's mode,
authorized paths and side effects BEFORE executing them. MCP configuration is not
accepted here; a server's read-only annotation is not permission enforcement.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import threading
import time
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence
from urllib.parse import urlsplit
from uuid import uuid4

from .transport import StdioJsonRpcTransport, TransportError
from .native_startup_clock import StartupBudget, expiry
from . import dynamic_tool_state


RUNTIME_VERSION = "0.157.1"
_PROVIDER = "workbench"
_KEY_ENV = "WB_LOCAL_AGENT_API_KEY"
_OWNER_FILE = ".890-runtime-home.json"
_OWNER = "890-local-agent-runtime-v1"
_SUMMARY_UNSET = object()
_PLATFORM_ENV = frozenset({
    "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "COMSPEC", "PATHEXT",
    "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PROGRAMFILES", "PROGRAMDATA",
    "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR",
})
_PROXY_ENV = frozenset({"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"})
_NETWORK_ENV = _PROXY_ENV | frozenset({
    "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "CODEX_CA_CERTIFICATE",
})


CHAT_MENU_MODELS = {
    'gpt-6.2-astra': 'GPT-6.2 Astra',
    'gpt-6.2-sol': 'GPT-6.2 Sol',
    'gpt-6-luna': 'GPT-6 Luna',
}
DEFAULT_CHAT_MODEL = 'gpt-6-luna'
RETIRED_CHAT_MODELS = ('gpt-6-astra', 'gpt-6.1-sol', 'gpt-5.6-luna')


@lru_cache(maxsize=1)
def reasoning_capabilities():
    """Intersect the pinned runtime catalog with ordinary Responses API efforts.

    Ultra enables delegation in Codex; this adapter does not enable that feature.
    Unknown/custom models keep their provider default and expose no fake control.
    """
    catalog = json.loads(Path(__file__).with_name("model_catalog_0_157_1.json").read_text(encoding="utf-8"))
    supported = {"low", "medium", "high", "xhigh", "max"}
    return {model["slug"]: {
        "options": [item["effort"] for item in model.get("supported_reasoning_levels", [])
                    if item["effort"] in supported],
        "default": model.get("default_reasoning_level"),
    } for model in catalog["models"] if model["slug"].startswith(("gpt-6-", "gpt-6.1-", "gpt-6.2-", "gpt-5.6-"))}


def validate_reasoning_effort(model, effort):
    if effort is not None and (not isinstance(effort, str)
            or effort not in reasoning_capabilities().get(model, {}).get("options", [])):
        raise ValueError("当前模型不支持此思考强度，请重新选择模型和强度。")
    return effort


@dataclass(frozen=True)
class CapturedConfiguration:
    """Private, per-attempt launch authority supplied by the trusted backend.

    The caller admits resources before any host discovery. open_session repeats
    admission under a lifetime lease before native bootstrap; this adapter does
    not discover resources, read bundle contents, or select a native release.
    """
    root: Path
    owner_root: Path
    reference: Any
    execution_policy: dict = field(repr=False)
    requirements_snapshot: dict = field(repr=False)
    admit_capsule: Callable = field(repr=False)
    env: dict = field(repr=False)
    deadline: float | StartupBudget = field(repr=False)
    dynamic_tools_resume: bool = False
    thread_history: bool = False
    skills_factory: Callable | None = field(default=None, repr=False)
    environment_factory: Callable | None = field(default=None, repr=False)
    history_workspace: Callable | None = field(default=None, repr=False)
    side_conversation_factory: Callable | None = field(default=None, repr=False)
    collaboration_factory: Callable | None = field(default=None, repr=False)

    memory_factory: Callable | None = field(default=None, repr=False)

    hook_mcp_authority: Any = field(default=None, repr=False)
    hook_mcp_target: Any = field(default=None, repr=False)
    verify_history_policy: Callable | None = field(default=None, repr=False)

    def __post_init__(self):
        from .configuration_bundle import BundleReference
        deadline = expiry(self.deadline)
        if (not isinstance(self.reference, BundleReference) or not callable(self.admit_capsule)
                or not isinstance(self.requirements_snapshot, dict) or not isinstance(self.env, dict)
                or isinstance(deadline, bool) or not isinstance(deadline, (int, float))
                or not math.isfinite(deadline) or type(self.dynamic_tools_resume) is not bool
                or type(self.thread_history) is not bool
                or self.verify_history_policy is not None and (not self.thread_history or not callable(self.verify_history_policy))
                or self.memory_factory is not None and (not callable(self.memory_factory) or not self.thread_history
                    or self.side_conversation_factory is not None)
                or self.skills_factory is not None and not callable(self.skills_factory)
                or self.environment_factory is not None and not callable(self.environment_factory)
                or self.side_conversation_factory is not None and (
                    not callable(self.side_conversation_factory) or not self.thread_history)
                or self.collaboration_factory is not None and (
                    not callable(self.collaboration_factory) or not self.thread_history or self.side_conversation_factory is not None)
                or self.history_workspace is not None and (
                    not callable(self.history_workspace) or not self.thread_history)
                or self.thread_history and not self.dynamic_tools_resume):
            raise ValueError('Invalid captured runtime authority')
        if self.hook_mcp_authority is not None or self.hook_mcp_target is not None:
            from .hook_mcp import HookMcpAuthority, HookMcpTargetBinding
            if (type(self.hook_mcp_authority) is not HookMcpAuthority
                    or self.hook_mcp_target is not None and (type(self.hook_mcp_target) is not HookMcpTargetBinding
                        or self.hook_mcp_target.authority is not self.hook_mcp_authority)):
                raise ValueError('Invalid captured Hook authority')
        policy = self.execution_policy
        if (not isinstance(policy, dict) or set(policy) != {
                'approvalPolicy', 'approvalsReviewer', 'sandbox', 'activePermissionProfile'}
                or not isinstance(policy['approvalPolicy'], (str, dict)) or not policy['approvalPolicy']
                or policy['approvalsReviewer'] not in ('user', 'auto_review')
                or not isinstance(policy['sandbox'], dict) or not isinstance(policy['sandbox'].get('type'), str)
                or not policy['sandbox']['type']):
            raise ValueError('Invalid captured execution policy')
        profile = policy['activePermissionProfile']
        if profile is not None and (not isinstance(profile, dict)
                or not isinstance(profile.get('id'), str) or not profile['id'].strip()):
            raise ValueError('Invalid captured execution policy')
        object.__setattr__(self, 'execution_policy', json.loads(json.dumps(policy)))
        for name in ('root', 'owner_root'):
            path = Path(getattr(self, name))
            if not path.is_absolute():
                raise ValueError('Captured runtime paths must be absolute')
            object.__setattr__(self, name, path)
        # Do not retain mutable caller dictionaries or expose launch secrets in
        # repr/metadata. The launcher validates their full contracts under pins.
        object.__setattr__(self, 'requirements_snapshot', json.loads(json.dumps(self.requirements_snapshot)))
        object.__setattr__(self, 'env', dict(self.env))


@dataclass(frozen=True)
class RuntimeSettings:
    exe: Path
    code_home: Path
    cwd: Path
    model: str
    base_url: str
    api_key: str = field(repr=False)
    tool_access: str = "host_tools"
    access_mode: str = "workspace_write"
    reasoning_effort: str | None = None
    local_thread_store_compression: bool = False
    resolved_configuration: dict | None = None
    captured_configuration: CapturedConfiguration | None = field(default=None, repr=False)
    desktop_cli: bool = False

    def __post_init__(self):
        captured = self.captured_configuration
        if captured is not None and not isinstance(captured, CapturedConfiguration):
            raise ValueError('Invalid captured runtime authority')
        # The captured launcher owns executable validation and release selection.
        for name in (("code_home", "cwd") if captured is not None else ("exe", "code_home", "cwd")):
            path = Path(getattr(self, name))
            if not path.is_absolute():
                raise ValueError(f"{name} must be an explicit absolute path")
            if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
                raise ValueError(f"{name} must not be a link")
            object.__setattr__(self, name, path.resolve())
        if (captured is None and not self.exe.is_file()) or not self.cwd.is_dir():
            raise ValueError("The runtime executable and working directory must exist")
        if self.code_home == self.code_home.parent or self.code_home == self.cwd or (
            self.code_home in self.cwd.parents or self.cwd in self.code_home.parents
        ):
            raise ValueError("Runtime home and working directory must be separate directories")
        if self.tool_access not in ("host_tools", "native_tools"):
            raise ValueError("tool_access must be host_tools or native_tools")
        if not isinstance(self.access_mode, str) or self.access_mode not in ("workspace_write", "request_approval", "auto_review", "full_access"):
            raise ValueError("access_mode must be workspace_write, request_approval, auto_review or full_access")
        if not isinstance(self.model, str) or not self.model.strip():
            raise ValueError("A configured model is required")
        if captured is None:
            validate_reasoning_effort(self.model, self.reasoning_effort)
        elif self.reasoning_effort is not None and (
                not isinstance(self.reasoning_effort, str) or not self.reasoning_effort.strip()):
            raise ValueError('Invalid admitted reasoning effort')
        if type(self.local_thread_store_compression) is not bool:
            raise ValueError("local_thread_store_compression must be a boolean")
        if captured is not None:
            if (self.resolved_configuration is not None
                    or Path(captured.reference.code_home) != self.code_home):
                raise ValueError('Captured runtime home or configuration does not match')
            # Full provider/model/resource admission belongs to the captured
            # launch path. Never project it into the legacy seven-field schema.
            return
        if self.resolved_configuration is not None:
            # Detach the admitted task snapshot from the caller's editable dict.
            snapshot = json.loads(json.dumps(self.resolved_configuration))
            from .configuration import validate_model, validate_snapshot
            validate_snapshot(snapshot)
            validate_model(snapshot, self.model)
            object.__setattr__(self, "resolved_configuration", snapshot)
        if not isinstance(self.api_key, str) or not self.api_key.strip():
            raise ValueError("A configured provider key is required")
        url = urlsplit(self.base_url)
        if (not url.hostname or url.username is not None or url.password is not None
                or url.query or url.fragment
                or not (url.scheme == "https" or (
                    url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1", "::1")
                ))):
            raise ValueError("Provider URL must use HTTPS (or loopback HTTP), without credentials or query")


def _configuration(settings: RuntimeSettings) -> dict | None:
    if settings.resolved_configuration is None:
        return None
    from .configuration import validate_model, validate_snapshot
    snapshot = validate_snapshot(settings.resolved_configuration)
    validate_model(snapshot, settings.model)
    return snapshot


def _summary_override(settings: RuntimeSettings, value, *, allow_null: bool):
    if value is None and allow_null:
        return None
    if not isinstance(value, str) or value not in {"auto", "concise", "detailed", "none"}:
        raise ValueError("推理摘要覆盖值无效。")
    if settings.captured_configuration is not None:
        return value
    from .configuration import supported
    options, reasons = supported(settings.model)
    if value not in options["model_reasoning_summary"]:
        raise ValueError(reasons.get("model_reasoning_summary", "当前模型不支持此推理摘要。"))
    return value


def _config(settings: RuntimeSettings) -> str:
    # JSON strings are valid TOML basic strings; ensure_ascii=False avoids JSON
    # surrogate pairs, which TOML does not permit for non-BMP Unicode characters.
    quote = lambda value: json.dumps(value, ensure_ascii=False)
    native = settings.tool_access == "native_tools"
    snapshot = _configuration(settings)
    reviewer = snapshot["approvals_reviewer"] if snapshot else (
        "auto_review" if settings.access_mode == "auto_review" else "user")
    configuration_lines = ([key + " = " + quote(value)
                            for key, value in snapshot["values"].items() if value is not None]
                           if snapshot else [
        'approval_policy = "on-request"' if settings.access_mode in {"request_approval", "auto_review"} else 'approval_policy = "never"',
        'sandbox_mode = "read-only"', 'web_search = "disabled"',
    ])
    lines = [
        "# Managed by " + _OWNER,
        'model_provider = "workbench"', "model = " + quote(settings.model),
        *configuration_lines, "approvals_reviewer = " + quote(reviewer),
        *(["model_catalog_json = " + quote(str(settings.code_home / "models.json"))] if reviewer == "auto_review" else []),
        'cli_auth_credentials_store = "ephemeral"',
        "allow_login_shell = false", "project_doc_max_bytes = 32768",
        "[model_providers.workbench]", 'name = "890 configured provider"',
        "base_url = " + quote(settings.base_url), 'wire_api = "responses"',
        'env_key = "' + _KEY_ENV + '"', "requires_openai_auth = false",
        "request_max_retries = 0", "stream_max_retries = 0", "stream_idle_timeout_ms = 90000",
        "[shell_environment_policy]", 'inherit = "core"',
        "ignore_default_excludes = false", "experimental_use_profile = false",
        "[shell_environment_policy.set]", 'PYTHONUTF8 = "1"', 'PYTHONIOENCODING = "utf-8"',
        "[shell_environment_policy.filters]", quote(_KEY_ENV) + ' = "exclude"',
        *[quote(name) + ' = "exclude"' for name in sorted(_NETWORK_ENV)],
        "[windows]", 'sandbox = "unelevated"', "[features]",
        "shell_tool = " + str(native).lower(), "view_image = " + str(native).lower(),
        "shell_snapshot = false", "shell_snapshot_v2 = false",
        "apps = false", "plugins = false", "hooks = false", "plugin_hooks = false",
        "js_repl = false", "code_mode = false", "code_mode_only = false",
        "multi_agent = false", "multi_agent_v2 = false", "memories = false",
        "default_mode_request_user_input = true",
        "local_thread_store_compression = " + str(settings.local_thread_store_compression).lower(),
        "tool_suggest = false", "skip_host_skill_discovery = true",
        "[tools.experimental_request_user_input]", "enabled = true",
    ]
    return "\n".join(lines) + "\n"


def _write_atomic(path: Path, data: bytes):
    temporary = path.with_name(path.name + "." + uuid4().hex + ".tmp")
    try:
        with temporary.open("xb") as handle:
            handle.write(data)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _prepare_home(settings: RuntimeSettings):
    """Only adopt an empty home, or update an unchanged config bearing our marker."""
    home = settings.code_home
    home.mkdir(parents=True, exist_ok=True)
    marker, config, catalog = home / _OWNER_FILE, home / "config.toml", home / "models.json"
    catalog_hash = None
    if marker.exists():
        try:
            if marker.is_symlink() or config.is_symlink():
                raise ValueError("linked managed file")
            owner = json.loads(marker.read_text(encoding="utf-8"))
            digest = hashlib.sha256(config.read_bytes()).hexdigest()
            if owner.get("owner") != _OWNER or owner.get("config_sha256") != digest:
                raise ValueError("changed managed file")
            catalog_hash = owner.get("catalog_sha256")
            if catalog.exists() and (catalog.is_symlink() or not catalog_hash
                                     or hashlib.sha256(catalog.read_bytes()).hexdigest() != catalog_hash):
                raise ValueError("changed managed catalog")
        except (OSError, ValueError, AttributeError):
            raise ValueError("Runtime home ownership/configuration does not match; refusing to overwrite") from None
    elif any(home.iterdir()):
        raise ValueError("Refusing to adopt a non-empty, unowned runtime home")
    snapshot = _configuration(settings)
    if (snapshot["approvals_reviewer"] if snapshot else settings.access_mode) == "auto_review":
        # Official pinned catalog; preserve model instructions/capabilities. The
        # documented ModelInfo override selects the user's actual provider model
        # for a separate native reviewer instead of unavailable codex-auto-review.
        source = Path(__file__).with_name("model_catalog_0_157_1.json")
        models = json.loads(source.read_text(encoding="utf-8"))["models"]
        model = next((model for model in models if model["slug"] == settings.model), None)
        if model is None:
            raise ValueError("此模型没有当前固定引擎的审核配置，不能启用帮我批准。")
        model["auto_review_model_override"] = settings.model
        payload = json.dumps({"models": [model]}, ensure_ascii=False).encode("utf-8")
        _write_atomic(catalog, payload)
        catalog_hash = hashlib.sha256(payload).hexdigest()
    data = _config(settings).encode("utf-8")
    _write_atomic(config, data)
    _write_atomic(marker, json.dumps({
        "owner": _OWNER, "runtime_version": RUNTIME_VERSION,
        "config_sha256": hashlib.sha256(data).hexdigest(),
        "catalog_sha256": catalog_hash,
    }).encode("utf-8"))


class _StartupCancellation:
    """Observe caller cancellation without making runtime cleanup cancel its task."""

    def __init__(self, caller):
        self._caller = caller
        self._closed = threading.Event()

    def is_set(self):
        return self._closed.is_set() or (self._caller is not None and self._caller.is_set())

    def set(self):
        self._closed.set()

    def wait(self, timeout=None):
        deadline = None if timeout is None else time.monotonic() + max(0, timeout)
        while not self.is_set():
            remaining = .005 if deadline is None else min(.005, deadline - time.monotonic())
            if remaining <= 0:
                return self.is_set()
            self._closed.wait(remaining)
        return True


class LocalAgentRuntime:
    """One private stdio process; the caller owns task state and event consumption.

    One caller must own a runtime home at a time. No config or key is discovered
    from the user's Codex installation. ``next_event`` does not wait for answers
    or execute tools. The caller must not send keys back as input/tool results.
    """

    def __init__(self, settings: RuntimeSettings, *,
                 transport_factory: Callable[..., Any] = StdioJsonRpcTransport,
                 cancel_event: threading.Event | None = None):
        self.settings = settings
        self._factory = transport_factory
        self._transport = None
        self._pending: dict[Any, dict] = {}
        self._pending_lock = threading.Lock()
        self._hook_grants, self._hook_cancels = {}, {}
        self._hook_bindings, self._hook_call_bindings = {}, {}
        self._lifecycle_lock = threading.Lock()
        self._closed = False
        self._starting = False
        self._tools_unconfirmed = bool(settings.captured_configuration
                                       and settings.captured_configuration.dynamic_tools_resume)
        self._startup_cancel = _StartupCancellation(cancel_event)

    def start(self) -> dict:
        if self.settings.captured_configuration is not None:
            return self._start_captured()
        if self._transport is not None:
            raise RuntimeError("Runtime is already started")
        _prepare_home(self.settings)
        # Honor explicit network configuration for the provider connection only.
        # The shell filters above prevent proxy credentials reaching tool commands.
        env = {k: v for k, v in os.environ.items() if k.upper() in _PLATFORM_ENV | _NETWORK_ENV}
        env.update(CODEX_HOME=str(self.settings.code_home), **{_KEY_ENV: self.settings.api_key})
        from .model_proxy import transport_environment
        env = transport_environment(env, self.settings.base_url)
        transport = self._factory(
            [str(self.settings.exe), *(["app-server"] if self.settings.desktop_cli else []),
             "--config", 'cli_auth_credentials_store="ephemeral"',
             "--strict-config", "--listen", "stdio://"],
            cwd=str(self.settings.cwd), env=env, redact_values=[self.settings.api_key,
                *[value for name, value in env.items() if name.upper() in _PROXY_ENV and value]],
        )
        with self._lifecycle_lock:
            if self._closed:
                transport.close()
                raise TransportError("Runtime was closed during startup")
            self._transport = transport
        try:
            result = transport.request("initialize", {
                "clientInfo": {"name": "890_local_agent", "version": "0.1.0"},
                "capabilities": {"experimentalApi": True},
            }, timeout=20)
            expected_version = "0.166.0" if self.settings.desktop_cli else RUNTIME_VERSION
            if (f"/{expected_version} " not in result.get("userAgent", "")
                    or Path(result.get("codexHome", "")).resolve() != self.settings.code_home):
                raise TransportError("The runtime version or isolated home does not match")
            transport.notify("initialized", {})
        except Exception:
            transport.close()
            detail = getattr(transport, "stderr_tail", "")[-1000:]
            detail = detail.replace(self.settings.api_key, "[REDACTED]")
            with self._lifecycle_lock:
                if self._transport is transport:
                    self._transport = None
            if detail:
                raise TransportError("本地智能助手启动失败：" + detail) from None
            raise
        return result

    def _start_captured(self) -> dict:
        from .configuration_launcher import LauncherError, open_session
        captured = self.settings.captured_configuration
        with self._lifecycle_lock:
            if self._closed or self._startup_cancel.is_set():
                raise LauncherError('cancelled')
            if self._starting or self._transport is not None:
                raise RuntimeError('Runtime is already started')
            self._starting = True
        try:
            session = open_session(captured.root, captured.owner_root, captured.reference,
                cwd=self.settings.cwd, env=captured.env,
                requirements_snapshot=captured.requirements_snapshot,
                admit_capsule=captured.admit_capsule, deadline=captured.deadline,
                cancel_event=self._startup_cancel, transport_factory=self._factory,
                **({'verify_history_policy': captured.verify_history_policy} if captured.verify_history_policy is not None else {}),
                **({'skills_factory': captured.skills_factory,
                    'environment_factory': captured.environment_factory, 'compatible_successor': True}
                   if captured.skills_factory is not None or captured.environment_factory is not None
                   or captured.side_conversation_factory is not None or captured.collaboration_factory is not None
                   or captured.memory_factory is not None else {}),
                **({'memory_factory': captured.memory_factory} if captured.memory_factory is not None else {}),
                **({'side_conversation_factory': captured.side_conversation_factory}
                   if captured.side_conversation_factory is not None else {}),
                **({'collaboration_factory': captured.collaboration_factory} if captured.collaboration_factory is not None else {}))
            with self._lifecycle_lock:
                # Retain the session even when cleanup fails so close can retry.
                self._transport = session
                if self._closed or self._startup_cancel.is_set():
                    session.close()
                    self._transport = None
                    raise LauncherError('cancelled')
                if (captured.dynamic_tools_resume
                        and session.initialize_result.get('dynamicToolsResume') is not True):
                    self._closed = True
                    session.close()
                    self._transport = None
                    raise LauncherError('tools-capability')
                if (captured.thread_history
                        and session.initialize_result.get('threadHistory') is not True):
                    self._closed = True
                    session.close()
                    self._transport = None
                    raise LauncherError('history-capability')
            return dict(session.initialize_result)
        except LauncherError as error:
            if error.cleanup_session is not None:
                with self._lifecycle_lock:
                    self._closed = True
                    self._transport = error.cleanup_session
            raise
        finally:
            with self._lifecycle_lock:
                self._starting = False

    def _rpc(self):
        if self._transport is None or (self.settings.captured_configuration is not None and self._closed):
            raise RuntimeError("Runtime is not started")
        return self._transport

    def _thread_params(self) -> dict:
        if self.settings.captured_configuration is not None:
            return {'model': self.settings.model, 'cwd': str(self.settings.cwd)}
        snapshot = _configuration(self.settings)
        if snapshot is not None:
            values = snapshot["values"]
            config = {key: value for key, value in values.items() if value is not None}
            if snapshot.get('restricted_project') or values["sandbox_mode"] in ("workspace-write", "danger-full-access"):
                # Pinned thread/start otherwise persists inferred trust into our
                # hash-protected home. Trust only this admitted cwd, temporarily
                # in the thread request; never a discovered parent Git root.
                trust_key = str(self.settings.cwd)
                if os.name == "nt":
                    trust_key = trust_key.translate(str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"))
                config["projects"] = {trust_key: {"trust_level": "untrusted" if snapshot.get('restricted_project') else "trusted"}}
            return {"model": self.settings.model, "modelProvider": _PROVIDER,
                    "cwd": str(self.settings.cwd), "approvalPolicy": values["approval_policy"],
                    "approvalsReviewer": snapshot["approvals_reviewer"], "sandbox": values["sandbox_mode"],
                    "config": config}
        review = self.settings.access_mode == "auto_review"
        return {"model": self.settings.model, "modelProvider": _PROVIDER,
                "cwd": str(self.settings.cwd), "approvalPolicy": "on-request" if self.settings.access_mode in {"request_approval", "auto_review"} else "never",
                "approvalsReviewer": "auto_review" if review else "user", "sandbox": "read-only"}

    def _captured_execute_policy(self):
        # A fresh ephemeral preflight thread supplied this native tuple. A
        # resumed thread may retain Plan permissions and is not its source.
        policy = self.settings.captured_configuration.execution_policy
        result = {key: json.loads(json.dumps(policy[key]))
                  for key in ('approvalPolicy', 'approvalsReviewer')}
        profile = policy['activePermissionProfile']
        if profile is not None:
            result['permissions'] = profile['id']
        else:
            result['sandboxPolicy'] = json.loads(json.dumps(policy['sandbox']))
        return result

    def start_thread(self, *, dynamic_tools: Sequence[Mapping[str, Any]] = (), developer_instructions: str = "") -> dict:
        """Tools must be approved backend definitions; no MCP/config overrides."""
        captured_tools = bool(self.settings.captured_configuration
                              and self.settings.captured_configuration.dynamic_tools_resume)
        if captured_tools:
            dynamic_tools = dynamic_tool_state.normalize_tools(list(dynamic_tools))
        params = self._thread_params()
        if self.settings.tool_access == "host_tools":
            params["environments"] = []
        if dynamic_tools:
            params["dynamicTools"] = json.loads(json.dumps(list(dynamic_tools)))
        if developer_instructions:
            params["developerInstructions"] = developer_instructions
        if captured_tools:
            self._tools_unconfirmed = True
        result = self._rpc().request("thread/start", params, timeout=20)
        if captured_tools:
            state = dynamic_tool_state.read_state(result, expected_tools=dynamic_tools)
            if state['revision'] != 0:
                raise dynamic_tool_state.ToolsStateError()
            self._tools_unconfirmed = False
        return result

    def resume_thread(self, thread_id: str, *, summary=_SUMMARY_UNSET, developer_instructions=None,
                      dynamic_tools=dynamic_tool_state.UNSET,
                      expected_tools_state=dynamic_tool_state.UNSET) -> dict:
        # Fixed 0.157.1 has no environments member in ThreadResumeParams.
        params = {**self._thread_params(), "threadId": thread_id}
        if developer_instructions is not None:
            if not isinstance(developer_instructions, str):
                raise ValueError('聊天执行说明无效。')
            params['developerInstructions'] = developer_instructions
        captured_tools = bool(self.settings.captured_configuration
                              and self.settings.captured_configuration.dynamic_tools_resume)
        if ((dynamic_tools is dynamic_tool_state.UNSET)
                != (expected_tools_state is dynamic_tool_state.UNSET)):
            raise ValueError('工具清单更新必须携带此前已确认的清单版本。')
        if dynamic_tools is not dynamic_tool_state.UNSET:
            if not captured_tools:
                raise ValueError('当前原生组件不支持在原会话中更新工具清单。')
            dynamic_tools = dynamic_tool_state.normalize_tools(dynamic_tools)
            params['dynamicToolsOverride'] = dynamic_tools
            params['dynamicToolsExpectedState'] = dynamic_tool_state.normalize_expected_state(expected_tools_state)
        if summary is not _SUMMARY_UNSET:
            # Only an accepted enum restores a prior turn's preference. Omitting
            # the config key alone still loads the managed home's base summary.
            value = _summary_override(self.settings, summary, allow_null=False)
            params["config"] = {**params.get("config", {}), "model_reasoning_summary": value}
        if captured_tools:
            self._tools_unconfirmed = True
        result = self._rpc().request("thread/resume", params, timeout=20)
        if captured_tools:
            state = dynamic_tool_state.read_state(result, thread_id=thread_id, expected_tools=dynamic_tools)
            if dynamic_tools is not dynamic_tool_state.UNSET:
                previous = params['dynamicToolsExpectedState']
                advance = state['revision'] - previous['revision']
                if (advance not in (0, 1)
                        or (advance == 0) != (state['digest'] == previous['digest'])):
                    raise dynamic_tool_state.ToolsStateError()
            self._tools_unconfirmed = False
        return result

    def read_thread(self, thread_id: str) -> dict:
        """Read persisted turns without starting a model turn."""
        result = self._rpc().request("thread/read", {"threadId": thread_id, "includeTurns": True}, timeout=20)
        if (self.settings.captured_configuration is not None
                and self.settings.captured_configuration.dynamic_tools_resume):
            dynamic_tool_state.read_state(result, thread_id=thread_id)
        return result

    def _history_rpc(self):
        captured = self.settings.captured_configuration
        if captured is None or not captured.thread_history:
            raise ValueError('当前原生组件尚未启用聊天分叉和历史编辑。')
        return self._rpc()

    @staticmethod
    def _history_id(value):
        if not isinstance(value, str) or not value.strip():
            raise ValueError('聊天或回合标识无效。')
        return value

    def fork_thread(self, thread_id: str, *, last_turn_id=None, before_turn_id=None) -> dict:
        """Fork native history only; the caller journals the outcome before binding.

        last_turn_id includes its turn; before_turn_id excludes it. A successful
        response does not authorize execution: pure-read the new thread's own
        receipt, persist its binding, then resume before an explicit user turn.
        """
        return self._fork_thread(thread_id, last_turn_id=last_turn_id, before_turn_id=before_turn_id)

    def handoff_fork_thread(self, thread_id: str) -> dict:
        """Only the active owner target lease may override history fork cwd."""
        self._history_rpc()
        captured = self.settings.captured_configuration
        if captured.history_workspace is None or self.settings.tool_access != 'native_tools':
            raise ValueError('聊天移交缺少私有目标工作区授权。')
        workspace = captured.history_workspace()
        # The private callback performs the same directory and V1 checks used
        # by dispatched turns, freshly within its still-active target lease.
        return self._fork_thread(thread_id, workspace=workspace)

    def _fork_thread(self, thread_id, *, last_turn_id=None, before_turn_id=None, workspace=None):
        rpc = self._history_rpc()
        if last_turn_id is not None and before_turn_id is not None:
            raise ValueError('分叉只能选择一个历史截断位置。')
        params = {**self._thread_params(), 'threadId': self._history_id(thread_id)}
        if workspace is not None:
            params.update(cwd=workspace['cwd'], runtimeWorkspaceRoots=[item['path'] for item in workspace['roots']])
        if self.settings.reasoning_effort is not None:
            params['config'] = {'model_reasoning_effort': self.settings.reasoning_effort}
        for key, value in (('lastTurnId', last_turn_id), ('beforeTurnId', before_turn_id)):
            if value is not None:
                params[key] = self._history_id(value)
        self._tools_unconfirmed = True
        result = rpc.request('thread/fork', params, timeout=20)
        thread = result.get('thread') if isinstance(result, dict) else None
        if (not isinstance(thread, dict) or not isinstance(thread.get('id'), str)
                or not thread['id'].strip() or thread['id'] == thread_id):
            # An invalid/lost acknowledgement is not a rejection. The caller
            # must reconcile its journal instead of issuing a second fork.
            raise TransportError('聊天分叉回执未能确认，请核对原操作状态。')
        return result

    def list_thread_turns(self, thread_id: str, *, cursor=None, limit=None,
                          sort_direction=None, items_view=None) -> dict:
        """Read one native history page without resuming or submitting a turn."""
        rpc = self._history_rpc()
        params = {'threadId': self._history_id(thread_id)}
        if cursor is not None:
            if not isinstance(cursor, str):
                raise ValueError('历史分页标识无效。')
            params['cursor'] = cursor
        if limit is not None:
            if type(limit) is not int or not 0 <= limit < 2**32:
                raise ValueError('历史分页数量无效。')
            params['limit'] = limit
        if sort_direction is not None:
            if sort_direction not in ('asc', 'desc'):
                raise ValueError('历史排序方向无效。')
            params['sortDirection'] = sort_direction
        if items_view is not None:
            if items_view not in ('notLoaded', 'summary', 'full'):
                raise ValueError('历史内容格式无效。')
            params['itemsView'] = items_view
        return rpc.request('thread/turns/list', params, timeout=20)

    def revert_thread(self, thread_id: str, before_turn_id: str) -> dict:
        """Revert a loaded paginated thread, excluding the selected turn.

        This does not undo filesystem changes. After any submitted mutation,
        execution remains blocked until resume confirms the retained tool state.
        """
        rpc = self._history_rpc()
        params = {'threadId': self._history_id(thread_id),
                  'beforeTurnId': self._history_id(before_turn_id)}
        self._tools_unconfirmed = True
        result = rpc.request('thread/revert', params, timeout=20)
        thread = result.get('thread') if isinstance(result, dict) else None
        if not isinstance(thread, dict) or thread.get('id') != thread_id:
            raise TransportError('聊天历史编辑回执未能确认，请核对原操作状态。')
        return result

    def read_requirements(self) -> dict:
        """Read installation policy only; no cwd or arbitrary config parameters."""
        return self._rpc().request("configRequirements/read", {}, timeout=10)

    def compact_thread(self, thread_id: str) -> dict:
        """Acceptance is not completion; observe contextCompaction and turn events."""
        if self._tools_unconfirmed:
            raise dynamic_tool_state.ToolsStateError()
        return self._rpc().request("thread/compact/start", {"threadId": thread_id}, timeout=20)

    def _require_ultra_collaboration(self):
        if self.settings.reasoning_effort != 'ultra':
            return
        from .configuration_launcher import LauncherSession
        captured, session = self.settings.captured_configuration, self._rpc()
        ack = (getattr(session, 'initialize_result', None) or {}).get('workbenchCollaboration')
        if (captured is None or captured.collaboration_factory is None
                or type(session) is not LauncherSession or session.returncode is not None
                or type(ack) is not dict or set(ack) != {'version', 'capabilityId',
                    'descriptorSha256', 'ownerInstanceId', 'generation', 'leaseId', 'enabled'}
                or ack['version'] != 1 or ack['enabled'] is not True):
            raise ValueError('Ultra 缺少已验证的私有协作连接，未发送模型请求。')

    def steer_turn(self, thread_id: str, turn_id: str, input: str | Sequence[Mapping[str, Any]], *,
                   client_user_message_id: str | None = None) -> dict:
        self._require_ultra_collaboration()
        if self._tools_unconfirmed:
            raise dynamic_tool_state.ToolsStateError()
        items = [{"type": "text", "text": input}] if isinstance(input, str) else list(input)
        params = {"threadId": thread_id, "expectedTurnId": turn_id, "input": items}
        if client_user_message_id is not None:
            params["clientUserMessageId"] = client_user_message_id
        return self._rpc().request("turn/steer", params, timeout=20)

    def start_turn(self, thread_id: str, input: str | Sequence[Mapping[str, Any]], *,
                   mode: str = "execute", summary=_SUMMARY_UNSET, workspace=None) -> dict:
        """Execute is the default; it adds no sample, questionnaire or plan gate.

        The broker must authorize input paths before supplying localImage items.
        Plan's native readOnly policy does not constrain host dynamic tools.
        """
        self._require_ultra_collaboration()
        if self._tools_unconfirmed:
            raise dynamic_tool_state.ToolsStateError()
        if mode not in ("execute", "plan"):
            raise ValueError("mode must be execute or plan")
        items = [{"type": "text", "text": input}] if isinstance(input, str) else list(input)
        policy = {"type": "readOnly", "networkAccess": False}
        if mode == "execute" and self.settings.tool_access == "native_tools":
            if self.settings.access_mode == "full_access":
                policy = {"type": "dangerFullAccess"}
            else:
                policy = {"type": "workspaceWrite", "writableRoots": [str(self.settings.cwd)],
                          "networkAccess": False, "excludeTmpdirEnvVar": True, "excludeSlashTmp": True}
        params = {
            "threadId": thread_id, "input": items, "sandboxPolicy": policy,
            "approvalPolicy": "on-request" if mode == "execute" and self.settings.access_mode in {"request_approval", "auto_review"} else "never",
            "approvalsReviewer": "auto_review" if mode == "execute" and self.settings.access_mode == "auto_review" else "user",
            "collaborationMode": {"mode": "plan" if mode == "plan" else "default", "settings": {
                "model": self.settings.model, "reasoning_effort": self.settings.reasoning_effort, "developer_instructions": None,
            }},
        }
        captured = self.settings.captured_configuration is not None
        if captured:
            # The bundle owns execute policy/provider/configuration. Keep the
            # server-resolved selection, including an explicit null effort.
            params = {'threadId': thread_id, 'input': items,
                      'collaborationMode': params['collaborationMode'],
                      'effort': self.settings.reasoning_effort}
            if mode == 'plan':
                params.update(sandboxPolicy={'type': 'readOnly', 'networkAccess': False},
                              approvalPolicy='never', approvalsReviewer='user')
            else:
                params.update(self._captured_execute_policy())
        snapshot = _configuration(self.settings)
        if snapshot is not None:
            values = snapshot["values"]
            policy = {"type": "readOnly", "networkAccess": False}
            if mode == "execute":
                if values["sandbox_mode"] == "danger-full-access":
                    policy = {"type": "dangerFullAccess"}
                elif values["sandbox_mode"] == "workspace-write":
                    policy = {"type": "workspaceWrite", "writableRoots": [str(self.settings.cwd)],
                              "networkAccess": values["sandbox_workspace_write.network_access"],
                              "excludeTmpdirEnvVar": True, "excludeSlashTmp": True}
            params.update(sandboxPolicy=policy,
                          approvalPolicy=values["approval_policy"] if mode == "execute" else "never",
                          approvalsReviewer=snapshot["approvals_reviewer"] if mode == "execute" else "user",
                          summary=values["model_reasoning_summary"])
        if self.settings.reasoning_effort is not None:
            params["effort"] = self.settings.reasoning_effort
        if self.settings.tool_access == "host_tools":
            params["environments"] = []  # Also mandatory on the first resumed turn.
        if summary is not _SUMMARY_UNSET:
            # Server-owned per-operation decision. Null means inherit native
            # thread state, while the enum "none" disables the summary.
            params["summary"] = _summary_override(self.settings, summary, allow_null=True)
        if workspace is not None:
            if self.settings.tool_access != 'native_tools':
                raise ValueError('Workspace overrides require the native tools runtime')
            from .file_open_with import _directory_identity
            if (not isinstance(workspace, dict) or set(workspace) != {'cwd', 'roots', 'project_id'}
                    or not isinstance(workspace['roots'], list) or not workspace['roots']):
                raise ValueError('Invalid operation workspace')
            roots = []
            for entry in workspace['roots']:
                path = Path(entry['path'])
                if (not path.is_absolute() or str(path.resolve()) != str(path)
                        or list(_directory_identity(path)) != entry['identity']):
                    raise ValueError('Operation workspace directory changed')
                roots.append(str(path))
            if workspace['cwd'] not in roots or len(set(roots)) != len(roots):
                raise ValueError('Operation workspace roots do not contain cwd')
            params.update(cwd=workspace['cwd'], runtimeWorkspaceRoots=roots)
            if params.get('sandboxPolicy', {}).get('type') == 'workspaceWrite':
                previous = params['sandboxPolicy'].get('writableRoots', []) if captured else []
                params['sandboxPolicy']['writableRoots'] = list(dict.fromkeys([*previous, *roots]))
        return self._rpc().request("turn/start", params, timeout=20)

    def next_event(self, timeout: float | None = None) -> dict:
        event = self._rpc().next_event(timeout=timeout)
        params = event.get("params") or {}
        with self._pending_lock:
            if event.get("id") is not None and event.get("method"):
                self._pending[event["id"]] = event
            elif event.get("method") == "serverRequest/resolved":
                cancel = self._hook_cancels.get(params.get("requestId"))
                if cancel is not None:
                    cancel.set()
                self._hook_call_bindings.pop(params.get("requestId"), None)
                self._pending.pop(params.get("requestId"), None)
            elif event.get("method") == "turn/completed":
                turn_id = (params.get("turn") or {}).get("id")
                for request_id, request in list(self._pending.items()):
                    value = request.get('params') or {}
                    if (request.get('method') == 'workbench/hooks/mcpCall'
                            and value.get('threadId') == params.get('threadId')
                            and value.get('turnId') in (None, turn_id)):
                        cancel = self._hook_cancels.get(request_id)
                        if cancel is not None:
                            cancel.set()
                        self._hook_call_bindings.pop(request_id, None)
                        self._pending.pop(request_id, None)
                self._pending = {key: request for key, request in self._pending.items()
                                 if (request.get("params") or {}).get("turnId") != turn_id}
        return event

    def bind_hook_mcp(self, broker, *, thread_id, operation_id, observer=None, captured=None, validate=None):
        if validate is not None:
            validate()
        binding = (observer, operation_id, object())
        with self._pending_lock:
            previous = self._hook_grants.pop(thread_id, None)
            prior_binding = self._hook_bindings.get(thread_id)
            self._hook_bindings[thread_id] = binding
            for request_id, active in self._hook_call_bindings.items():
                if active is prior_binding and request_id in self._hook_cancels:
                    self._hook_cancels[request_id].set()
        if previous is not None:
            previous.close()
        captured = captured if captured is not None else self.settings.captured_configuration
        if captured is None or captured.hook_mcp_authority is None:
            return False
        try:
            target = getattr(captured, 'hook_mcp_target', None)
            cwd = self.settings.cwd if target is None else target.validate(broker, self, thread_id)
            response = self._rpc().request('hooks/list', {'cwds': [str(cwd)]}, timeout=20)
            if target is None:
                grant = captured.hook_mcp_authority.bind(broker, response, thread_id=thread_id, operation_id=operation_id)
            else:
                grant = captured.hook_mcp_authority.bind(broker, response, thread_id=thread_id, operation_id=operation_id,
                    target_binding=target, runtime=self)
            if validate is not None:
                try:
                    validate()
                except Exception:
                    with self._pending_lock:
                        if self._hook_bindings.get(thread_id) is binding:
                            self._hook_bindings.pop(thread_id)
                    grant.close()
                    return False
        except Exception:
            # A Hook catalog failure denies Hook calls; it does not fail the model turn.
            return False
        with self._pending_lock:
            accepted = not self._closed and self._hook_bindings.get(thread_id) is binding
            if accepted:
                self._hook_grants[thread_id] = grant
        if not accepted:
            grant.close()
        return accepted

    def hook_mcp_claim_live(self, request_id, *, thread_id, operation_id, observer,
                            event_run_id, handler_key):
        """Read-only proof of one current private claim; no bind, dispatch or replay."""
        with self._pending_lock:
            request = self._pending.get(request_id)
            binding = self._hook_bindings.get(thread_id)
            cancel = self._hook_cancels.get(request_id)
            if (self._closed or self._startup_cancel.is_set() or observer is None
                    or request is None or request.get('method') != 'workbench/hooks/mcpCall'
                    or binding is None or binding[0] is not observer or binding[1] != operation_id
                    or self._hook_call_bindings.get(request_id) is not binding
                    or cancel is None or cancel.is_set()):
                return False
            params = request.get('params') or {}
            deadline = params.get('deadlineUnixMs')
            return (params.get('threadId') == thread_id and params.get('eventRunId') == event_run_id
                and params.get('handlerKey') == handler_key and type(deadline) is int
                and deadline > time.time() * 1000)

    def retire_hook_mcp(self, *, thread_id, operation_id, observer=None):
        with self._pending_lock:
            binding = self._hook_bindings.get(thread_id)
            if binding is None or binding[0] is not observer or binding[1] != operation_id:
                return False
            self._hook_bindings.pop(thread_id)
            grant = self._hook_grants.pop(thread_id, None)
            for request_id, active in self._hook_call_bindings.items():
                if active is binding and request_id in self._hook_cancels:
                    self._hook_cancels[request_id].set()
        if grant is not None:
            grant.close()
        return True

    def execute_hook_mcp(self, request_id, *, thread_id, operation_id, turn_id, cancel_event, validate, reserve, finish, observer=None):
        from .hook_mcp import HookCancellation
        with self._pending_lock:
            request = self._pending_request(request_id, 'workbench/hooks/mcpCall')
            grant = self._hook_grants.get(thread_id)
            binding = self._hook_bindings.get(thread_id)
            if (grant is None or binding is None or binding[0] is not observer or binding[1] != operation_id
                    or (request.get('params') or {}).get('threadId') != thread_id
                    or request_id in self._hook_call_bindings):
                raise ValueError('MCP Hook owner grant is unavailable')
            cancel = threading.Event()
            self._hook_cancels[request_id] = cancel
            self._hook_call_bindings[request_id] = binding
            params = json.loads(json.dumps(request['params']))
        try:
            return grant.execute(params, operation_id=operation_id, turn_id=turn_id,
                cancel_event=HookCancellation(cancel_event, self._startup_cancel, cancel),
                validate=validate, reserve=reserve, finish=finish)
        finally:
            with self._pending_lock:
                self._hook_cancels.pop(request_id, None)

    def complete_hook_mcp(self, request_id, result=None, *, thread_id=None, operation_id=None, observer=None, builtin_request=None):
        if builtin_request is not None:
            return False
        with self._pending_lock:
            request = self._pending.get(request_id)
            if request is None:
                return False
            self._pending_request(request_id, 'workbench/hooks/mcpCall')
            actual_thread = (request.get('params') or {}).get('threadId')
            binding = self._hook_bindings.get(actual_thread)
            claimed = self._hook_call_bindings.get(request_id)
            if observer is not None:
                if (thread_id != actual_thread or binding is None or binding[0] is not observer
                        or binding[1] != operation_id or (claimed is not None and claimed is not binding)
                        or (result is not None and claimed is None)):
                    return False
            elif ((binding is not None and binding[0] is not None)
                    or (claimed is not None and claimed[0] is not None)):
                return False
            if result is None:
                self._rpc().respond(request_id, error={'code': -32073, 'message': 'Captured MCP Hook call failed or unavailable'})
            else:
                if not isinstance(result, dict) or set(result) != {'content', 'isError'}:
                    raise ValueError('Invalid MCP Hook response')
                self._rpc().respond(request_id, result)
            self._pending.pop(request_id, None)
            self._hook_call_bindings.pop(request_id, None)
            return True

    def builtin_hook_budget(self, request_id, builtin_request=None):
        # Ordinary TOML MCP receipts do not admit the separate builtin protocol.
        if builtin_request is not None:
            raise ValueError('Builtin Hook cleanup is not admitted')
        return None

    def is_builtin_hook_cleanup(self, request_id, *, thread_id, turn_id, builtin_request=None):
        return False

    def _pending_request(self, request_id: Any, method: str) -> dict:
        request = self._pending.get(request_id)
        if request is None or request.get("method") != method:
            raise ValueError("No matching pending server request")
        return request

    def answer_question(self, request_id: Any, answers: Mapping[str, Sequence[str]], *, auto_resolve=False):
        with self._pending_lock:
            request = self._pending_request(request_id, "item/tool/requestUserInput")
            ids = {q["id"] for q in request["params"]["questions"]}
            if type(auto_resolve) is not bool or (auto_resolve and answers != {}):
                raise ValueError("Automatic question resolution must contain empty answers")
            if not auto_resolve and (not answers or set(answers) != ids or any(
                isinstance(values, (str, bytes)) or not values
                or any(not isinstance(value, str) or not value.strip() for value in values)
                for values in answers.values()
            )):
                raise ValueError("Answers must include every pending question and contain lists of nonempty text")
            self._rpc().respond(request_id, {"answers": {
                key: {"answers": list(values)} for key, values in answers.items()
            }})
            self._pending.pop(request_id, None)

    def complete_tool_call(self, request_id: Any, content_items: Sequence[Mapping[str, Any]], *, success: bool):
        """Return a broker-checked result; this method does not execute any tool."""
        if not isinstance(success, bool):
            raise ValueError("success must be boolean")
        with self._pending_lock:
            self._pending_request(request_id, "item/tool/call")
            self._rpc().respond(request_id, {"contentItems": list(content_items), "success": success})
            self._pending.pop(request_id, None)

    def reject_request(self, request_id: Any):
        """Fail an unsupported server request; never invent an approval result."""
        with self._pending_lock:
            if request_id not in self._pending:
                raise ValueError("No matching pending server request")
            self._rpc().respond(request_id, error={"code": -32601, "message": "Unsupported by 890 runtime adapter"})
            self._pending.pop(request_id, None)

    def answer_approval(self, request_id: Any, decision: str):
        """A single pending native approval; never grant session-wide approval."""
        if decision not in {"accept", "decline"}:
            raise ValueError("Invalid approval decision")
        with self._pending_lock:
            request = self._pending.get(request_id)
            method = (request or {}).get("method")
            if method not in {"item/commandExecution/requestApproval", "item/fileChange/requestApproval",
                              "item/permissions/requestApproval"}:
                raise ValueError("No matching pending approval")
            if method == "item/permissions/requestApproval":
                requested = request["params"].get("permissions") or {}
                result = {"permissions": {key: value for key, value in requested.items()
                                          if key in {"network", "fileSystem"} and value is not None}
                          if decision == "accept" else {}, "scope": "turn"}
            else:
                result = {"decision": decision}
            self._rpc().respond(request_id, result)
            self._pending.pop(request_id, None)

    def approve_guardian_denial(self, thread_id: str, event: Mapping[str, Any]):
        """Submit only a manager-retained, exact denied action for one reviewed retry."""
        captured = self.settings.captured_configuration
        review = captured.execution_policy['approvalsReviewer'] == 'auto_review' if captured else self.settings.access_mode == 'auto_review'
        if not review or event.get("status") != "denied" or not event.get("id"):
            raise ValueError("No eligible denied auto-review")
        return self._rpc().request("thread/approveGuardianDeniedAction", {
            "threadId": thread_id, "event": dict(event),
        }, timeout=20)

    def interrupt(self, thread_id: str, turn_id: str) -> dict:
        """Request cancellation; only turn/completed confirms the final status."""
        return self._rpc().request("turn/interrupt", {"threadId": thread_id, "turnId": turn_id}, timeout=10)

    def close(self):
        self._startup_cancel.set()
        with self._pending_lock:
            for cancel in self._hook_cancels.values():
                cancel.set()
            grants = list(self._hook_grants.values())
            self._hook_grants.clear()
            self._hook_bindings.clear()
            self._hook_call_bindings.clear()
        for grant in grants:
            grant.close()
        if self.settings.captured_configuration is not None:
            try:
                with self._lifecycle_lock:
                    self._closed = True
                    if self._transport is not None:
                        # LauncherSession closes the process before releasing
                        # directory/file/admission pins. Keep it for retry when
                        # either close fails; RPC is already disabled by closed.
                        self._transport.close()
                        self._transport = None
            finally:
                with self._pending_lock:
                    self._pending.clear()
            return
        with self._lifecycle_lock:
            self._closed = True
            transport, self._transport = self._transport, None
        with self._pending_lock:
            self._pending.clear()
        if transport is not None:
            transport.close()

    def __enter__(self):
        self.start()
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
