import { useState } from "react";
import { ChartColumnIncreasingIcon, CheckIcon, ChevronRightIcon, ClapperboardIcon, HeadsetIcon, PresentationIcon, TagsIcon } from "lucide-react";
import { domesticSkills, type DomesticSkillState, type DomesticSkillId } from "@t3tools/contracts";
import { Button } from "./ui/button";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogDescription, DialogPanel, DialogFooter } from "./ui/dialog";
import { changeDomesticSkill } from "./chat/domesticSkillState";

const artwork = {
  video: { Icon: ClapperboardIcon, color: "bg-indigo-600" },
  "shop-report": { Icon: ChartColumnIncreasingIcon, color: "bg-emerald-700" },
  presentation: { Icon: PresentationIcon, color: "bg-orange-600" },
  "service-reply": { Icon: HeadsetIcon, color: "bg-sky-600" },
  "product-copy": { Icon: TagsIcon, color: "bg-fuchsia-700" },
};

export function DomesticSkillRow({ id, state, onUse }: {
  id: DomesticSkillId;
  state: DomesticSkillState | undefined;
  onUse: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const spec = domesticSkills[id];
  const { Icon, color } = artwork[id];
  const installed = !!state?.installed;
  const progress = state?.progress ?? -1;
  const pending = busy || progress >= 0;
  const pendingLabel = progress > 0 ? progress + "%" : "处理中…";
  async function change(action: "install" | "remove") {
    setBusy(true);
    setError("");
    try {
      await changeDomesticSkill(id, action);
      if (action === "remove") setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="rounded-xl px-3 py-3 hover:bg-muted/40">
      <div className="flex items-center gap-3">
        <button type="button" aria-haspopup="dialog" aria-label={`查看${spec.title}详情`}
          className="group flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-primary"
          onClick={() => setOpen(true)}>
          <span className="relative flex size-10 shrink-0 items-center justify-center rounded-lg border bg-card">
            <span className={`flex size-7 items-center justify-center rounded-lg text-white ${color}`}><Icon aria-hidden="true" className="size-5" /></span>
            {installed && <span role="img" aria-label="已添加" className="absolute -bottom-1 -right-1 rounded-full bg-emerald-600 p-0.5 text-white ring-2 ring-background"><CheckIcon className="size-3" /></span>}
          </span>
          <span className="min-w-0">
            <span className="flex items-center gap-1 text-sm font-medium group-hover:text-primary">{spec.title}<ChevronRightIcon aria-hidden="true" className="size-3 text-muted-foreground" /></span>
            <span className="block text-xs text-muted-foreground">{spec.detail}</span>
          </span>
        </button>
        <Button size="sm" variant="outline" className="rounded-full" disabled={pending || !state}
          onClick={() => installed ? setOpen(true) : void change("install")}>
          {pending ? pendingLabel : installed ? "管理" : "添加"}
        </Button>
      </div>
      {error && !open && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{spec.title}</DialogTitle>
            <DialogDescription className="leading-relaxed">{spec.introduction}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-4 text-sm">
            <section>
              <h3 className="font-semibold">技能的作用</h3>
              <p className="mt-1 leading-relaxed text-muted-foreground">{spec.purpose}</p>
            </section>
            <section>
              <h3 className="font-semibold">主要功能</h3>
              <dl className="mt-2 space-y-2">
                {spec.features.map(({ label, text }) => (
                  <div key={label} className="grid grid-cols-[5em_1fr] gap-3 leading-relaxed">
                    <dt className="font-medium">{label}</dt>
                    <dd className="text-muted-foreground">{text}</dd>
                  </div>
                ))}
              </dl>
            </section>
            {installed && <p className="mt-4 text-xs text-muted-foreground">已添加版本 {state.installed}</p>}
            {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
          </DialogPanel>
          <DialogFooter>
            {installed ? <>
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => void change("remove")}>移除技能</Button>
              {state.latest && state.latest !== state.installed && <Button size="sm" variant="outline" disabled={pending} onClick={() => void change("install")}>更新到 {state.latest}</Button>}
              <Button size="sm" disabled={pending} onClick={() => { setOpen(false); onUse(); }}>添加到聊天</Button>
            </> : <Button size="sm" disabled={pending || !state} onClick={() => void change("install")}>{pending ? pendingLabel : "添加"}</Button>}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </article>
  );
}
