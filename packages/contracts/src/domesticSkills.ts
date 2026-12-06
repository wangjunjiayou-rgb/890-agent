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
    name: "全网视频一键下载",
    title: "全网视频一键下载，素材随时回放",
    category: "视频",
    detail: "微信视频号、抖音、快手、小红书、B 站的公开分享视频，一键存成可离线回看的 MP4。",
    introduction: "让 890 Agent 成为您内容团队的视频素材助手。",
    purpose: "您挑选值得研究的作品，890 Agent 负责从公开分享链接中保存可下载的视频。选品会、短视频拍摄或直播复盘时，团队可以直接打开本地素材，对照讨论开场、镜头和卖点。",
    features: [
      { label: "平台支持", text: "识别微信视频号、抖音、快手、小红书和 B 站的公开分享链接。" },
      { label: "素材保存", text: "将平台提供下载地址的视频保存为本地 MP4 文件。" },
      { label: "本地回看", text: "从下载面板打开保存目录，找到作品后即可播放或交给同事参考。" },
    ],
  },
  "shop-report": {
    name: "店铺经营报表",
    title: "店铺业绩一眼看透，账能追到原单",
    category: "办公",
    detail: "成交、退款、热销款一表看齐。日报到月报都能做，待核对的金额可追到原表行。",
    introduction: "让 890 Agent 成为您店铺的经营分析助手。",
    purpose: "您定下要复盘的日期和经营问题，890 Agent 根据订单表和退款表生成报表。店长能直接看本期成交与退款，运营也能拿着同一份 Excel 追查具体订单。",
    features: [
      { label: "经营复盘", text: "生成日报、周报或月报，汇总支付订单数、实付金额和退款额。" },
      { label: "商品表现", text: "有商品编码和单品金额时，按商品汇总销售额，比较哪些款卖得好。" },
      { label: "明细核对", text: "保留源文件和原始行，将待核对记录单独列入工作表。" },
    ],
  },
  presentation: {
    name: "一键做 PPT",
    title: "一份材料，变身整套汇报 PPT",
    category: "办公",
    detail: "把店铺复盘或新品方案做成逐页可编辑的 PPT，还能转成离线网页，打开就能讲。",
    introduction: "让 890 Agent 成为您团队的汇报策划和演示稿制作助手。",
    purpose: "您确定讲给谁听、希望他们记住什么，890 Agent 把月报、活动复盘或新品方案编排成逐页演示稿。比如给店长做月度汇报，可以先讲业绩，再解释变化，最后落到下月行动。",
    features: [
      { label: "内容编排", text: "提炼逐页标题、关键数字和结论，把文字、图片和表格放到对应页面。" },
      { label: "可编辑 PPT", text: "导出 PPTX，可在 WPS 或 PowerPoint 中修改文字、表格和版式。" },
      { label: "网页演示", text: "生成可离线播放的 HTML，也可把已有 PPT 转成网页演示稿。" },
    ],
  },
  "service-reply": {
    name: "客服回复助手",
    title: "查清包裹到哪，一键拟好客服回复",
    category: "客服",
    detail: "接入快递100，按运单轨迹拟好催件回复。遇到退换货，按店规写好答复、标出待核实事项。",
    introduction: "让 890 Agent 成为您店铺客服团队的专业回复助手。",
    purpose: "您定下处理目标和店铺规则，890 Agent 根据买家原话和已知订单情况拟好回复。客服拿到的是一段可以直接复制的答复，以及回复前还需要核实的事项。",
    features: [
      { label: "物流催件", text: "连接快递100并提供运单号后，按实际物流轨迹说明包裹到了哪里。" },
      { label: "退换售后", text: "依据店铺规则拟写退换货、退款或补偿答复，讲清买家下一步该怎么做。" },
      { label: "人工核实", text: "把未确认的时效、费用或补偿单独列出，方便客服确认后再回复。" },
    ],
  },
  "product-copy": {
    name: "商品标题与卖点",
    title: "一份商品资料，写齐整套上新文案",
    category: "运营",
    detail: "一次交付 3 个标题、3 条主图卖点和一段详情页文案。运营挑标题，设计直接拿短句配图。",
    introduction: "让 890 Agent 成为您店铺运营和设计团队的商品文案助手。",
    purpose: "您确定商品要卖给谁、想突出什么，890 Agent 从商品资料中提炼有依据的卖点，把同一组参数分别写成适合搜索、主图和详情页的文案。运营挑标题，设计拿短句配图。",
    features: [
      { label: "商品标题", text: "从搜索词、使用场景和购买理由三个方向拟标题，可按平台和字数调整。" },
      { label: "主图卖点", text: "提炼三条适合配图的短句，把商品特点写成买家看得懂的利益点。" },
      { label: "详情页介绍", text: "写出一段完整的商品介绍，材质、规格和性能等具体说法以商品资料为准。" },
    ],
  },
} satisfies Record<DomesticSkillId, {
  name: string;
  title: string;
  category: string;
  detail: string;
  introduction: string;
  purpose: string;
  features: { label: string; text: string }[];
}>;
export function domesticSkillMentionName(id: DomesticSkillId) {
  return `890-${id}`;
}
export type DomesticSkillState = {
  instructionPath?: string;
  id: DomesticSkillId;
  installed: string;
  latest: string;
  progress: number;
};
