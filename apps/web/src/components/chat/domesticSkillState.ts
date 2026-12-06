import { useEffect } from "react";
import { create } from "zustand";
import { domesticSkillMentionName, domesticSkills, type ServerProviderSkill, type DomesticSkillId, type DomesticSkillState } from "@t3tools/contracts";

const useStore = create<{ rows: DomesticSkillState[]; ready: boolean }>(() => ({
  rows: [],
  ready: false,
}));
let request = 0;
export async function refreshSkills(check = false) {
  const bridge = window.desktopBridge?.domesticSkills;
  if (!bridge) return;
  const seq = ++request;
  const rows = await bridge.list(check);
  if (seq === request) useStore.setState({ rows, ready: true });
}
export function useDomesticSkills(enabled: boolean) {
  const state = useStore();
  useEffect(() => {
    if (enabled) void refreshSkills().catch(() => {});
  }, [enabled]);
  return state;
}
export async function changeDomesticSkill(id: DomesticSkillId, action: "install" | "remove") {
  const bridge = window.desktopBridge?.domesticSkills;
  if (!bridge) throw Error("当前客户端不支持本机技能");
  const timer = window.setInterval(() => void refreshSkills().catch(() => {}), 350);
  try {
    const r = await bridge.change(id, action);
    if (r.error) throw Error(r.error);
  } finally {
    window.clearInterval(timer);
    await refreshSkills();
  }
}
export function installedOfficeSkillMentions(rows: readonly DomesticSkillState[]): ServerProviderSkill[] {
  return rows.filter((row) => row.installed && row.id !== "video").map((row) => ({
    name: domesticSkillMentionName(row.id),
    displayName: domesticSkills[row.id].name,
    description: domesticSkills[row.id].detail,
    path: row.instructionPath ?? "",
    enabled: true,
  }));
}
export function requestedOfficeSkill(text: string): DomesticSkillId | undefined {
  const picked = (Object.keys(domesticSkills) as DomesticSkillId[]).find((id) =>
    text.startsWith("使用「" + domesticSkills[id].name + "」") ||
    text.split(/\s+/).includes(`$${domesticSkillMentionName(id)}`),
  );
  if (picked) return picked;
  if (/(?:做|制作|生成|导出|转成|转换|转为|生成一份).{0,16}(?:ppt|幻灯片|网页演示)/i.test(text))
    return "presentation";
  if (/(?:生成|整理|做|汇总|输出|写).{0,15}(?:经营报表|店铺报表|日报|周报|月报)/.test(text))
    return "shop-report";
  if (
    /(?:写|起草|拟|生成).{0,12}(?:客服回复|售后话术)|(?:帮我回复|回复一下)(?:买家|顾客)/.test(text)
  )
    return "service-reply";
  if (/(?:写|生成|优化|提炼).{0,12}(?:商品标题|商品卖点|主图卖点|详情页文案)/.test(text))
    return "product-copy";
}
