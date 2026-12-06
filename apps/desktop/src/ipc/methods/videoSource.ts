export class VideoError extends Error {}

const pageHosts = [
  "www.douyin.com",
  "douyin.com",
  "v.douyin.com",
  "www.iesdouyin.com",
  "www.bilibili.com",
  "bilibili.com",
  "m.bilibili.com",
  "b23.tv",
  "bili2233.cn",
  "xhslink.com",
  "xhslink.cn",
  "www.xiaohongshu.com",
  "www.kuaishou.com",
  "v.kuaishou.com",
  "kuaishou.com",
  "m.gifshow.com",
  "weixin.qq.com",
  "channels.weixin.qq.com",
  "finder.video.qq.com",
  "finder.video.wechat.com",
];

export function shareUrl(text: string): URL {
  for (const match of text.slice(0, 8192).matchAll(/https?:\/\/[a-zA-Z0-9./_?#%&=+~:@-]+/gi)) {
    try {
      const url = new URL(match[0].replace(/[.,]+$/, ""));
      if (validPage(url)) {
        url.protocol = "https:";
        return url;
      }
    } catch {
      /* Share text can contain unrelated or incomplete links. */
    }
  }
  throw new VideoError("请粘贴抖音、B 站、小红书、快手或微信视频号的视频分享链接。");
}

export function validPage(url: URL): boolean {
  return (
    ["https:", "http:"].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    !url.port &&
    (pageHosts.includes(url.hostname) || url.hostname.endsWith(".m.chenzhongtech.com"))
  );
}

export function videoIdentity(url: URL) {
  if (!validPage(url)) return null;
  if (isMediaUrl(url, "channels")) {
    return { platform: "channels", id: "视频号", media: url.href } as const;
  }
  if (url.hostname === "www.xiaohongshu.com") {
    const id = /^\/(?:explore|discovery\/item)\/([a-f0-9]{24})(?:\/|$)/i.exec(url.pathname)?.[1];
    if (id)
      return {
        platform: "xhs",
        id,
        page: url.origin + "/discovery/item/" + id + url.search,
      } as const;
  }
  if (
    ["www.kuaishou.com", "kuaishou.com", "m.gifshow.com"].includes(url.hostname) ||
    url.hostname.endsWith(".m.chenzhongtech.com")
  ) {
    const id = /^\/(?:short-video|fw\/photo)\/([a-zA-Z0-9_-]+)(?:\/|$)/.exec(url.pathname)?.[1];
    if (id)
      return {
        platform: "kuaishou",
        id,
        page: "https://m.gifshow.com/fw/photo/" + id + url.search,
      } as const;
  }
  if (url.hostname === "weixin.qq.com" || url.hostname === "channels.weixin.qq.com") {
    const id =
      url.hostname === "weixin.qq.com"
        ? /^\/sph\/([a-zA-Z0-9_-]+)\/?$/.exec(url.pathname)?.[1]
        : url.pathname === "/finder-preview/pages/sph"
          ? url.searchParams.get("id")
          : null;
    if (id && /^[a-zA-Z0-9_-]{1,80}$/.test(id))
      return {
        platform: "channels",
        id,
        page: "https://channels.weixin.qq.com/finder-preview/pages/sph?id=" + id,
      } as const;
  }
  if (["www.douyin.com", "www.iesdouyin.com", "douyin.com"].includes(url.hostname)) {
    const id =
      /^\/(?:share\/)?video\/(\d{10,22})(?:\/|$)/.exec(url.pathname)?.[1] ??
      url.searchParams.get("modal_id");
    if (id && /^\d{10,22}$/.test(id)) return { platform: "douyin", id } as const;
  }
  if (["www.bilibili.com", "bilibili.com", "m.bilibili.com"].includes(url.hostname)) {
    const id = /^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)(?:\/|$)/i.exec(url.pathname)?.[1];
    const part = Number(url.searchParams.get("p") ?? 1);
    if (id && Number.isSafeInteger(part) && part >= 1)
      return { platform: "bili", id, part } as const;
  }
  return null;
}

const cdns = {
  douyin: ["douyinvod.com", "douyinvod.cn"],
  bili: ["bilivideo.com", "bilivideo.cn"],
  xhs: ["xhscdn.com"],
  kuaishou: [
    "kwai.net",
    "kwaicdn.com",
    "ksyuncdn.com",
    "gifshow.com",
    "ksapisrv.com",
    "kwaivod.com",
    "yximgs.com",
  ],
  channels: ["finder.video.qq.com", "finder.video.wechat.com"],
};
export function isMediaUrl(url: URL, platform: keyof typeof cdns) {
  const domains = cdns[platform];
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    (domains.some((domain) => url.hostname === domain || url.hostname.endsWith("." + domain)) ||
      (platform === "bili" && /^upos-[a-z0-9-]+\.akamaized\.net$/.test(url.hostname)))
  );
}
