import { useCallback, useEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import { ArrowLeftIcon, CheckIcon, LinkIcon, PlugIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../state/environments";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { useComposerDraftStore } from "../composerDraftStore";
import { domesticSkillMentionName, domesticSkills, domesticSkillIds, type DomesticSkillId } from "@t3tools/contracts";
import { DomesticSkillRow } from "./DomesticSkillRow";
import { useDomesticSkills, refreshSkills } from "./chat/domesticSkillState";
import { attachLocalVideo } from "./chat/LocalVideoComposer";
import { useNavigateToMainApp } from "./sidebar/mainAppLocation";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
  DialogClose,
} from "./ui/dialog";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

import type { DomesticConnectorId } from "@t3tools/contracts";
import { randomUUID } from "../lib/utils";

type ConnectorSpec = {
  id: DomesticConnectorId;
  name: string;
  detail: string;
  category: string;
  field: string;
  help?: string;
};
const connectors: ConnectorSpec[] = [
  {
    id: "sellersprite",
    category: "电商",
    name: "卖家精灵",
    detail: "查询亚马逊选品、关键词和竞品数据。",
    field: "MCP 密钥",
    help: "https://www.sellersprite.com/v3/mcp-manager",
  },
  {
    id: "feishu",
    category: "办公协作",
    name: "飞书",
    detail: "读取云文档正文，查看多维表格中的数据表清单。",
    field: "App Secret",
    help: "https://open.feishu.cn/app",
  },
  {
    id: "wecom",
    category: "办公协作",
    name: "企业微信",
    detail: "使用企业授权的文档和智能表格工具。",
    field: "文档 MCP 授权地址",
    help: "https://open.work.weixin.qq.com/help2/pc/cat?doc_id=21672",
  },
  {
    id: "kuaidi100",
    category: "物流与地图",
    name: "快递100",
    detail: "查运单轨迹、签收状态和预计时效。",
    field: "快递100 API Key",
    help: "https://api.kuaidi100.com/document/how-to-use-mcp-service",
  },
  {
    id: "kdocs",
    name: "金山文档",
    category: "办公协作",
    detail: "在官方页面登录，读取个人云文档和表格。",
    field: "",
  },
  {
    id: "dingtalk",
    category: "办公协作",
    name: "钉钉",
    detail: "从钉钉 MCP 广场复制文档或待办服务地址。其他服务可通过 URL 单独添加。",
    field: "Streamable HTTP 服务地址",
    help: "https://mcp.dingtalk.com",
  },
  {
    id: "doudian",
    category: "电商",
    name: "抖店",
    detail: "查询店铺订单和商品。请先在抖店后台授权自用型应用，并开通两项查询权限。",
    field: "店铺 ID",
    help: "https://op.jinritemai.com/docs/guide-docs/6/583",
  },
  {
    id: "jushuitan",
    category: "电商",
    name: "聚水潭 ERP",
    detail: "查询今天更新的待出库单，需要商家已开通销售出库查询权限。",
    field: "商家 Access Token",
    help: "https://openweb.jushuitan.com",
  },
  {
    id: "amap",
    category: "物流与地图",
    name: "高德地图",
    detail: "查门店位置、距离和出行路线。",
    field: "高德 Web 服务 Key",
    help: "https://console.amap.com/dev/key/app",
  },
];

function ConnectorRow({
  spec,
  saved,
  onStatus,
  onChange,
}: {
  spec: ConnectorSpec;
  saved?: boolean | undefined;
  onStatus: (id: DomesticConnectorId, configured: boolean) => void;
  onChange?: () => void;
}) {
  const bridge = window.desktopBridge?.domesticConnectors;
  const custom = spec.id.startsWith("custom_");
  const usesAppCredentials = spec.id === "jushuitan" || spec.id === "doudian";
  const manual = !["wecom", "feishu", "kdocs"].includes(spec.id);
  const [name, setName] = useState(custom ? spec.name : "");
  const [appSecret, setAppSecret] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const credentialForm = manual && (!saved || editing);
  const formId = `connector-credentials-${spec.id}`;
  const firstInput = useRef<HTMLInputElement>(null);
  const [secret, setSecret] = useState(""),
    [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false),
    [waiting, setWaiting] = useState(false);
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      if (!bridge) return;
      try {
        const configured = await bridge.configured(spec.id);
        const progress = manual
          ? undefined
          : await bridge.configure({ id: spec.id, action: "progress", secret: "", appId: "" });
        if (!alive) return;
        onStatus(spec.id, configured);
        setWaiting(Boolean(progress?.waiting));
        if (progress?.message) setMessage(progress.message);
      } catch {
        if (alive) setMessage("无法读取授权状态。");
      }
    };
    void poll();
    const timer = waiting ? setInterval(() => void poll(), 1200) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [bridge, spec.id, manual, waiting, onStatus]);
  const run = async (action: "connect" | "cancel" | "save" | "test" | "remove") => {
    if (!bridge || busy) return;
    setBusy(true);
    try {
      const result = await bridge.configure({
        id: spec.id,
        action,
        secret:
          action === "save"
            ? usesAppCredentials
              ? JSON.stringify(
                  spec.id === "doudian"
                    ? { appSecret, shopId: secret }
                    : { appSecret, token: secret },
                )
              : secret
            : "",
        appId: name,
      });
      setMessage(result.message);
      setWaiting(Boolean(result.waiting));
      if (result.ok && action === "save") {
        setSecret("");
        setAppSecret("");
        onStatus(spec.id, true);
        setEditing(false);
        setOpen(false);
      }
      if (result.ok && action === "remove") {
        onStatus(spec.id, false);
        setEditing(false);
        setSecret("");
        setAppSecret("");
        setOpen(false);
      }
      if (result.ok && (action === "save" || action === "remove")) onChange?.();
    } catch {
      setMessage("连接未完成，请重试。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        setEditing(false);
        setName(custom ? spec.name : "");
        setAppSecret("");
        setSecret("");
        setMessage("");
      }}
    >
      <article
        aria-label={spec.name}
        className="rounded-xl px-3 py-3 hover:bg-muted/40 focus-within:bg-muted/40"
      >
        <div className="flex items-center gap-3">
          <span className="relative flex size-10 shrink-0 items-center justify-center rounded-lg border bg-card">
            {custom ? (
              <PlugIcon className="size-5 text-muted-foreground" />
            ) : (
              <img
                alt=""
                src={`${import.meta.env.BASE_URL}connector-icons/${spec.id}.png`}
                className="size-6 object-contain"
              />
            )}
            {saved && (
              <span
                aria-label="已添加"
                role="img"
                className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-emerald-600 text-white ring-2 ring-background"
              >
                <CheckIcon className="size-3" strokeWidth={3} />
              </span>
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{spec.name}</div>
            <p title={spec.detail} className="truncate text-xs text-muted-foreground">
              {spec.detail}
            </p>
          </div>
          {waiting ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void run("cancel")}
            >
              取消授权
            </Button>
          ) : saved || manual ? (
            <DialogTrigger
              render={<Button size="sm" variant="outline" className="rounded-full" />}
              disabled={busy || saved === undefined}
            >
              {saved ? "管理" : "添加"}
            </DialogTrigger>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="rounded-full"
              disabled={busy || saved === undefined}
              onClick={() => void run("connect")}
            >
              添加
            </Button>
          )}
        </div>
        {!open && (busy || message) && (
          <div role="status" className="mt-1 text-xs text-muted-foreground">
            {busy ? "正在处理…" : message}
          </div>
        )}
      </article>
      <DialogPopup
        bottomStickOnMobile={false}
        initialFocus={credentialForm ? firstInput : undefined}
      >
        <DialogHeader>
          <DialogTitle>
            {saved ? (editing ? "更新凭据" : "管理") : "添加"} · {spec.name}
          </DialogTitle>
          <DialogDescription>{spec.detail}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {credentialForm && (
            <form
              id={formId}
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void run("save");
              }}
            >
              {(custom || usesAppCredentials) && (
                <label className="block text-xs">
                  {custom ? "连接器名称" : "应用 App Key"}
                  <input
                    ref={firstInput}
                    disabled={busy}
                    required
                    maxLength={80}
                    className="mt-1 block w-full rounded-md border bg-transparent px-3 py-2"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              )}
              {usesAppCredentials && (
                <label className="block text-xs">
                  应用 App Secret
                  <input
                    disabled={busy}
                    required
                    type="password"
                    autoComplete="off"
                    className="mt-1 block w-full rounded-md border bg-transparent px-3 py-2"
                    value={appSecret}
                    onChange={(e) => setAppSecret(e.target.value)}
                  />
                </label>
              )}
              <label className="block text-xs">
                {spec.field}
                <input
                  ref={custom || usesAppCredentials ? undefined : firstInput}
                  disabled={busy}
                  required
                  type={spec.id === "doudian" ? "text" : "password"}
                  className="mt-1 block w-full rounded-md border bg-transparent px-3 py-2"
                  value={secret}
                  autoComplete="off"
                  onChange={(e) => setSecret(e.target.value)}
                />
              </label>
              {spec.help && (
                <button
                  type="button"
                  className="text-xs underline"
                  onClick={() => void window.desktopBridge?.openExternal(spec.help!)}
                >
                  前往官方平台
                </button>
              )}
            </form>
          )}
          {!credentialForm && saved && (
            <div className="flex flex-wrap gap-2">
              {manual && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setEditing(true);
                    setMessage("");
                  }}
                >
                  更新凭据
                </Button>
              )}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run("test")}>
                测试连接
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run("remove")}>
                断开连接
              </Button>
            </div>
          )}
          {message && (
            <p role="status" className="mt-2 text-sm">
              {message}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" disabled={busy} />}>
            {credentialForm ? "取消" : "关闭"}
          </DialogClose>
          {credentialForm && (
            <Button
              type="submit"
              form={formId}
              disabled={
                busy ||
                !secret.trim() ||
                ((custom || usesAppCredentials) && !name.trim()) ||
                (usesAppCredentials && !appSecret.trim())
              }
            >
              {busy ? "正在验证…" : "验证并保存"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AddConnectorByUrl({ onAdded }: { onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const urlInput = useRef<HTMLInputElement>(null);
  const bridge = window.desktopBridge?.domesticConnectors;
  const save = async () => {
    if (!bridge || busy || !url.trim() || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const result = await bridge.configure({
        id: `custom_${randomUUID().replaceAll("-", "")}`,
        action: "save",
        appId: name.trim(),
        secret: url.trim(),
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setOpen(false);
      onAdded();
    } catch {
      setError("连接未完成，请重试。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) {
          setName("");
          setUrl("");
          setError("");
        }
        setOpen(next);
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        <PlusIcon className="size-4" />
        通过 URL 添加
      </DialogTrigger>
      <DialogPopup bottomStickOnMobile={false} initialFocus={urlInput}>
        <DialogHeader>
          <div className="flex items-center gap-3 pr-6">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
              <LinkIcon className="size-5" />
            </span>
            <div>
              <DialogTitle>通过 URL 添加连接器</DialogTitle>
              <DialogDescription>连接支持 Streamable HTTP 的 MCP 服务。</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogPanel>
          <form
            id="add-connector-url"
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label className="block text-sm font-medium">
              MCP 服务 URL
              <input
                ref={urlInput}
                required
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://…"
                className="mt-1 block w-full rounded-md border bg-background px-3 py-2 font-normal"
                disabled={busy}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
            <label className="block text-sm font-medium">
              连接器名称
              <input
                required
                maxLength={80}
                placeholder="在列表中显示的名称"
                className="mt-1 block w-full rounded-md border bg-background px-3 py-2 font-normal"
                disabled={busy}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </form>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" disabled={busy} />}>取消</DialogClose>
          <Button
            type="submit"
            form="add-connector-url"
            disabled={busy || !bridge || !url.trim() || !name.trim()}
          >
            {busy ? "正在验证…" : "验证并保存"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function SkillLibraryPage({ showConnected = false }: { showConnected?: boolean }) {
  const gt = useGT(),
    router = useRouter(),
    back = useNavigateToMainApp();
  const primary = usePrimaryEnvironmentId(),
    scratch = useScratchProject();
  const [issue, setIssue] = useState("");
  const [customRows, setCustomRows] = useState<ConnectorSpec[]>([]);
  const [section, setSection] = useState<"技能" | "连接器">(showConnected ? "连接器" : "技能");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("全部");
  const [addedOnly, setAddedOnly] = useState(showConnected);
  const [states, setStates] = useState<Record<string, boolean>>({});
  const onStatus = useCallback((id: DomesticConnectorId, configured: boolean) => {
    setStates((previous) =>
      previous[id] === configured ? previous : { ...previous, [id]: configured },
    );
  }, []);
  const catalog = [...connectors, ...customRows];
  const addedCount = catalog.filter((spec) => states[spec.id]).length;
  const search = query.trim().toLowerCase();
  const visible = (spec: ConnectorSpec) =>
    (!addedOnly || states[spec.id]) &&
    (category === "全部" || spec.category === category) &&
    [spec.id, spec.name, spec.detail, spec.category].join(" ").toLowerCase().includes(search);
  const isSkills = section === "技能";
  const skillState = useDomesticSkills(isSkills);
  useEffect(() => {
    if (isSkills) void refreshSkills(true).catch(() => {});
  }, [isSkills]);
  const installedCount = skillState.rows.filter((r) => r.installed).length;
  const shownSkills = domesticSkillIds.filter((id) => {
    const spec = domesticSkills[id];
    return (
      (!addedOnly || skillState.rows.some((r) => r.id === id && r.installed)) &&
      (category === "全部" || spec.category === category) &&
      [spec.title, spec.name, spec.detail, id].join(" ").toLowerCase().includes(search)
    );
  });
  const count = isSkills ? shownSkills.length : catalog.filter(visible).length;
  const categories = isSkills
    ? ["全部", ...new Set(domesticSkillIds.map((id) => domesticSkills[id].category))]
    : [
        "全部",
        ...new Set(catalog.map((spec) => spec.category)),
        ...(customRows.length ? [] : ["自定义"]),
      ];
  const refreshCustom = async () => {
    try {
      const items = await window.desktopBridge?.domesticConnectors?.listCustom();
      setCustomRows(
        (items ?? []).map((item) => ({
          id: item.id as DomesticConnectorId,
          name: item.name,
          field: "MCP 服务 URL",
          detail: "自定义 MCP 服务",
          category: "自定义",
        })),
      );
    } catch {
      setIssue("无法读取本机自定义连接器。");
    }
  };
  useEffect(() => {
    void refreshCustom();
  }, []);
  const attach = async (id: DomesticSkillId) => {
    await back();
    const current = () => resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    if (!current()) {
      const env = scratch.scratchEnvironmentId(primary);
      if (!env) {
        await router.navigate({ to: "/skills" });
        setIssue("本机聊天尚未就绪，请稍后重试。");
        return;
      }
      await scratch.startScratchThread(env);
    }
    const target = current();
    if (!target) return;
    if (id === "video") {
      attachLocalVideo(
        target.kind === "draft" ? target.draftId : scopedThreadKey(target.threadRef),
      );
      return;
    }
    const ref = target.kind === "draft" ? target.draftId : target.threadRef;
    const drafts = useComposerDraftStore.getState();
    const old = drafts.getComposerDraft(ref)?.prompt ?? "";
    const token = `$${domesticSkillMentionName(id)}`;
    if (!old.split(/\s+/).includes(token)) drafts.setPrompt(ref, token + " " + old);
  };
  return (
    <SidebarInset className="h-dvh min-h-0">
      <WorkspacePageHeader electron>
        <Button
          variant="ghost"
          size="icon-sm"
          className="no-drag"
          aria-label="返回聊天"
          onClick={() => void back()}
        >
          <ArrowLeftIcon className="size-4" />
        </Button>
        <span className="text-sm">{gt("Skill library")}</span>
      </WorkspacePageHeader>
      <main className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col px-4 pt-5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2 border-b pb-3">
          <nav aria-label="技能·连接器目录" className="flex gap-1 rounded-lg bg-muted p-1">
            {(["技能", "连接器"] as const).map((item) => (
              <Button
                key={item}
                size="sm"
                variant={section === item ? "outline" : "ghost"}
                aria-pressed={section === item}
                onClick={() => {
                  if (item === section) return;
                  setSection(item);
                  setQuery("");
                  setCategory("全部");
                  setAddedOnly(false);
                }}
              >
                {item}
              </Button>
            ))}
          </nav>
          {
            <Button
              size="sm"
              variant={addedOnly ? "secondary" : "ghost"}
              className="ml-auto"
              aria-pressed={addedOnly}
              onClick={() => {
                setAddedOnly(!addedOnly);
                setCategory("全部");
                setQuery("");
              }}
            >
              已添加 {isSkills ? installedCount : addedCount} 个
            </Button>
          }
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <label className="flex min-w-36 flex-1 items-center gap-2 rounded-lg border bg-background px-3 focus-within:ring-2 focus-within:ring-ring">
            <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
            <input
              type="search"
              aria-label={`搜索${section}`}
              placeholder={`搜索${section}…`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
            />
          </label>
          {!isSkills && (
            <AddConnectorByUrl
              onAdded={() => {
                setCategory("自定义");
                setQuery("");
                void refreshCustom();
              }}
            />
          )}
        </div>
        <div className="my-3 flex flex-wrap gap-1">
          {categories.map((item) => (
            <Button
              key={item}
              size="sm"
              variant={category === item ? "default" : "ghost"}
              className="rounded-full"
              aria-pressed={category === item}
              onClick={() => setCategory(item)}
            >
              {item}
            </Button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-6">
          {issue && (
            <p role="status" className="text-sm">
              {issue}
            </p>
          )}
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {section} · {count}
          </p>
          {count === 0 && (
            <p className="px-3 py-6 text-sm text-muted-foreground">
              {addedOnly && (isSkills ? !installedCount : !addedCount)
                ? isSkills
                  ? "还没有添加技能。"
                  : "还没有添加连接器。"
                : `没有找到匹配的${section}。`}
            </p>
          )}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-x-5 gap-y-1">
            {isSkills &&
              shownSkills.map((id) => (
                <DomesticSkillRow
                  key={id}
                  id={id}
                  state={skillState.rows.find((r) => r.id === id)}
                  onUse={() => void attach(id)}
                />
              ))}
            {catalog.map((spec) => (
              <div key={spec.id} hidden={isSkills || !visible(spec)}>
                <ConnectorRow
                  spec={spec}
                  saved={states[spec.id]}
                  onStatus={onStatus}
                  {...(spec.id.startsWith("custom_") ? { onChange: refreshCustom } : {})}
                />
              </div>
            ))}
          </div>
        </div>
      </main>
    </SidebarInset>
  );
}
