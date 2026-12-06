import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "./ui/button";

type Step = 0 | 1 | 2 | 3;
const seenKey = "890.first-chat-guide.seen";
let step: Step = 0;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const guideStep = () => step;
export const useGuideStep = () => useSyncExternalStore(subscribe, guideStep, () => 0 as Step);
export function setGuideStep(next: Step) {
  step = next;
  if (!next) localStorage.setItem(seenKey, "1");
  for (const listener of listeners) listener();
}
export function guideUnseen() {
  return !localStorage.getItem(seenKey);
}

const instructions = {
  1: ["打开设置", "点击左下角的设置，为第一次聊天配置密钥。"],
  2: ["填写 API 密钥", "在访问密钥框中粘贴你的 API 密钥，然后点击保存。"],
  3: ["开始新聊天", "点击首页中间的「新聊天」，直接开始无项目对话。"],
} as const;

export function FirstChatTip({ current }: { current: 1 | 2 | 3 }) {
  const layer = useRef<HTMLDivElement>(null);
  const hole = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = layer.current!;
    const anchor = document.querySelector<HTMLElement>(`[data-first-chat="${current}"]`);
    if (!anchor) return;
    panel.showPopover();
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const box = card.current!;
      const margin = 12;
      Object.assign(hole.current!.style, {
        left: `${rect.left - 4}px`, top: `${rect.top - 4}px`,
        width: `${rect.width + 8}px`, height: `${rect.height + 8}px`,
      });
      const left = Math.min(innerWidth - box.offsetWidth - margin, Math.max(margin, rect.left));
      const top = rect.bottom + margin + box.offsetHeight < innerHeight
        ? rect.bottom + margin : Math.max(margin, rect.top - box.offsetHeight - margin);
      Object.assign(box.style, { left: `${left}px`, top: `${top}px` });
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    observer.observe(card.current!);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    // Settings has an opening transition that also moves the target.
    document.addEventListener("transitionend", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
      document.removeEventListener("transitionend", position, true);
      panel.hidePopover();
    };
  }, [current]);
  return (
    <div ref={layer} popover="manual" className="pointer-events-none fixed inset-0 m-0 size-full overflow-hidden border-0 bg-transparent p-0">
      <div ref={hole} aria-hidden="true" className="absolute rounded-lg ring-2 ring-primary" style={{ boxShadow: "0 0 0 100vmax rgb(0 0 0 / 45%)" }} />
      <div ref={card} role="region" aria-label="首次使用引导" className="pointer-events-auto absolute w-72 max-w-[calc(100vw-24px)] rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg">
        <p className="text-xs text-muted-foreground">{current}/3</p>
        <p className="mt-1 font-semibold">{instructions[current][0]}</p>
        <p className="my-2 text-sm">{instructions[current][1]}</p>
        <Button size="xs" variant="ghost" onClick={() => setGuideStep(0)}>跳过引导</Button>
      </div>
    </div>
  );
}
