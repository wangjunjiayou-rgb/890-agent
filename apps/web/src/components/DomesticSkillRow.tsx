import { useState } from "react";
import {
  BookOpenIcon,
  CheckIcon,
  DownloadIcon,
  PresentationIcon,
  MessagesSquareIcon,
  TableIcon,
  TypeIcon,
} from "lucide-react";
import { domesticSkills, type DomesticSkillState, type DomesticSkillId } from "@t3tools/contracts";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";
import { changeDomesticSkill } from "./chat/domesticSkillState";

const icons = {
  video: DownloadIcon,
  "shop-report": TableIcon,
  presentation: PresentationIcon,
  "service-reply": MessagesSquareIcon,
  "product-copy": TypeIcon,
};
export function DomesticSkillRow({
  id,
  state,
  onUse,
}: {
  id: DomesticSkillId;
  state: DomesticSkillState | undefined;
  onUse: () => void;
}) {
  const [manage, setManage] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const { name, detail } = domesticSkills[id],
    Icon = icons[id] ?? BookOpenIcon;
  const progress = state?.progress ?? -1;
  const installed = !!state?.installed;
  async function change(action: "install" | "remove") {
    setBusy(true);
    setError("");
    try {
      await changeDomesticSkill(id, action);
      if (action === "remove") setManage(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="rounded-xl px-3 py-3 hover:bg-muted/40">
      <div className="flex items-center gap-3">
        <span className="relative flex size-10 shrink-0 items-center justify-center rounded-lg border bg-card">
          <Icon className="size-5 text-muted-foreground" />
          {installed && (
            <CheckIcon
              aria-label="已安装"
              className="absolute -bottom-1 -right-1 size-4 rounded-full bg-emerald-600 p-0.5 text-white"
            />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{name}</p>
          <p className="text-xs text-muted-foreground">{detail}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="rounded-full"
          disabled={busy || progress >= 0 || !state}
          onClick={() => (installed ? setManage(true) : void change("install"))}
        >
          {busy || progress >= 0
            ? progress > 0
              ? progress + "%"
              : "处理中…"
            : installed
              ? "管理"
              : "下载"}
        </Button>
      </div>
      {error && !manage && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      )}
      <Dialog open={manage} onOpenChange={setManage}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription>{detail}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <p className="text-sm">已安装版本 {state?.installed}</p>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void change("remove")}>
              卸载技能
            </Button>
            {state?.latest && state.latest !== state.installed && (
              <Button size="sm" disabled={busy} onClick={() => void change("install")}>
                更新到 {state.latest}
              </Button>
            )}
            {
              <Button
                size="sm"
                onClick={() => {
                  setManage(false);
                  onUse();
                }}
              >
                添加到聊天
              </Button>
            }
            <Button size="sm" variant="outline" onClick={() => setManage(false)}>
              完成
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </article>
  );
}
