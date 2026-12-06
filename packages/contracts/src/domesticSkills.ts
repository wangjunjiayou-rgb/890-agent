export const domesticSkillIds = [
  "video",
  "shop-report",
  "presentation",
  "service-reply",
  "product-copy",
] as const;
export type DomesticSkillId = (typeof domesticSkillIds)[number];
export const domesticSkills = {
  video: {
    name: "视频下载",
    category: "视频",
    detail: "粘贴分享链接，将支持平台的视频保存到本机。",
  },
  "shop-report": {
    name: "店铺经营报表",
    category: "办公",
    detail: "从订单、退款表生成日报、周报或月报，附 Excel 明细。",
  },
  presentation: {
    name: "一键做 PPT",
    category: "办公",
    detail: "制作可编辑 PPT 或离线网页演示，也可转换已有 PPT。",
  },
  "service-reply": {
    name: "客服回复助手",
    category: "客服",
    detail: "结合买家问题、店铺规则和物流轨迹起草回复。",
  },
  "product-copy": {
    name: "商品标题与卖点",
    category: "运营",
    detail: "根据商品资料撰写标题、主图卖点和详情页文案。",
  },
} satisfies Record<DomesticSkillId, { name: string; category: string; detail: string }>;
export type DomesticSkillState = {
  id: DomesticSkillId;
  installed: string;
  latest: string;
  progress: number;
};
