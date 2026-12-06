import { app, BrowserWindow, session } from "electron";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  isMediaUrl,
  shareUrl,
  validPage,
  VideoError,
  videoIdentity,
} from "../../../apps/desktop/src/ipc/methods/videoSource.ts";

const client =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const folder = () => path.join(app.getPath("downloads"), "890 Agent");

async function resolveShare(text: string) {
  let url = shareUrl(text);
  for (let hop = 0; hop < 6; hop++) {
    const identity = videoIdentity(url);
    if (identity) return identity;
    if (!validPage(url)) break;
    const response = await fetch(url, {
      redirect: "manual",
      headers: { "User-Agent": client },
      signal: AbortSignal.timeout(12000),
    });
    await response.body?.cancel();
    const next = response.headers.get("location");
    if (!next || response.status < 300 || response.status >= 400) break;
    url = new URL(next, url);
    url.protocol = "https:";
  }
  throw new VideoError("没有找到视频，请从视频的分享菜单复制链接。");
}

const mobileClient =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1";
async function publicPlayerMedia(
  id: string,
  platform: "douyin" | "kuaishou" | "channels",
  page: string,
) {
  const name = { douyin: "抖音", kuaishou: "快手", channels: "微信视频号" }[platform];
  const playerSession = session.fromPartition("890-public-video");
  playerSession.setPermissionCheckHandler(() => false);
  playerSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  const player = new BrowserWindow({
    show: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      session: playerSession,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  const wc = player.webContents;
  wc.setAudioMuted(true);
  wc.setUserAgent(platform === "douyin" ? client : mobileClient);
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (event) => event.preventDefault());
  wc.on("will-redirect", (event) => event.preventDefault());
  const refuseDownload = (event: Electron.Event) => event.preventDefault();
  playerSession.on("will-download", refuseDownload);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ready = new Promise<string>((resolve, reject) => {
      wc.once("dom-ready", () => {
        // Read the source of the public video element after the official embed has initialized.
        void wc
          .executeJavaScript(
            `new Promise(resolve => {
              const check = () => {
                const video = document.querySelector('video');
                const source = video?.currentSrc || video?.querySelector('source')?.src;
                if (source?.startsWith('https://') && video.readyState >= 1) return resolve(source);
                if (${platform === "channels"} && /前往微信观看|仅支持在微信内/.test(document.body.innerText)) return resolve("");
                setTimeout(check, 200);
              };
              check();
            })`,
          )
          .then(resolve, reject);
      });
      timer = setTimeout(
        () =>
          reject(
            new VideoError(
              platform === "channels"
                ? "此视频号链接未提供可公开下载的视频。如果分享页提示前往微信，请在微信中查看。"
                : name + "未提供可保存的视频，请确认这是一条可在浏览器播放的视频。",
            ),
          ),
        30000,
      );
      void wc.loadURL(page).catch(reject);
    });
    const url = await ready;
    if (!url) throw new VideoError("该视频号分享页提示前往微信观看，未提供可保存的视频文件。");
    return { url, name: name + "-" + id, referrer: new URL(page).origin + "/" };
  } finally {
    clearTimeout(timer);
    playerSession.off("will-download", refuseDownload);
    if (!player.isDestroyed()) player.destroy();
  }
}

async function xhsMedia(id: string, page: string) {
  const res = await fetch(page, {
    headers: { "User-Agent": mobileClient },
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
  });
  const html = res.ok ? await res.text() : "";
  const match = /window\.__SETUP_SERVER_STATE__\s*=\s*([\s\S]*?)<\/script>/.exec(html);
  let note;
  if (match) {
    try {
      note = JSON.parse(match[1]!.trim().replace(/;$/, "")).LAUNCHER_SSR_STORE_PAGE_DATA?.noteData;
    } catch {
      /* A login or app-only page may not provide public video metadata. */
    }
  }
  const url = note?.video?.media?.stream?.h264?.find(
    (entry: { masterUrl?: string }) => entry?.masterUrl,
  )?.masterUrl;
  if (note?.noteId !== id || note?.type !== "video" || typeof url !== "string")
    throw new VideoError("这条小红书笔记未提供公开视频。请复制视频笔记的完整分享文案。");
  const media = new URL(url);
  if (media.protocol === "http:") media.protocol = "https:";
  return {
    url: media.href,
    name: "小红书-" + (note.title || id),
    referrer: "https://www.xiaohongshu.com/",
  };
}

async function biliJson(api: string, params: URLSearchParams) {
  const response = await fetch("https://api.bilibili.com/x/" + api + "?" + params, {
    headers: { "User-Agent": client, Referer: "https://www.bilibili.com/" },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new VideoError("B 站暂时无法访问，请稍后重试。");
  const result = await response.json();
  if (result.code !== 0 || !result.data)
    throw new VideoError("B 站未提供该视频，请确认它可以公开播放。");
  return result.data;
}

async function publicBiliMedia(id: string, part: number) {
  const params = new URLSearchParams(/^av/i.test(id) ? { aid: id.slice(2) } : { bvid: id });
  const info = await biliJson("web-interface/view", params);
  const cid = info.pages?.[part - 1]?.cid;
  if (!cid) throw new VideoError("没有找到所选的 B 站分集。");
  const media = await biliJson(
    "player/playurl",
    new URLSearchParams({
      bvid: info.bvid,
      cid: String(cid),
      qn: "32",
      fnval: "1",
      platform: "html5",
    }),
  );
  if (media.durl?.length !== 1 || !media.durl[0]?.url)
    throw new VideoError("该视频没有提供可直接保存的 MP4。");
  return {
    url: String(media.durl[0].url),
    name: String(info.title) + (part > 1 ? " P" + part : ""),
    referrer: "https://www.bilibili.com/",
  };
}

async function channelsMedia(id: string, page: string) {
  try {
    return await publicPlayerMedia(id, "channels", page);
  } catch {
    // The public share card often contains only a cover. Resolve its canonical URL alone.
  }
  const resolver = new URL("https://api.bugpk.com/api/wxsph");
  resolver.searchParams.set("url", "https://weixin.qq.com/sph/" + id);
  try {
    const response = await fetch(resolver, {
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (response.ok) {
      const payload = await response.json();
      const media = payload?.data;
      if (
        Number(payload?.code) === 200 &&
        typeof media?.url === "string" &&
        isMediaUrl(new URL(media.url), "channels")
      ) {
        const title = typeof media.title === "string" && media.title.trim() ? media.title : id;
        return {
          url: media.url as string,
          name: "微信视频号-" + title,
          referrer: "https://channels.weixin.qq.com/",
        };
      }
    }
  } catch {
    // Resolver outages and malformed responses both leave the share without a usable video.
  }
  throw new VideoError("视频号分享页和 BugPK 解析服务都未提供可下载的视频，请稍后重试。");
}

export async function saveMedia(text: string) {
  const identity = await resolveShare(text);
  const source =
    "media" in identity && identity.media !== undefined
      ? { url: identity.media, name: "微信视频号", referrer: "https://channels.weixin.qq.com/" }
      : identity.platform === "channels"
        ? await channelsMedia(identity.id, identity.page)
        : identity.platform === "bili"
          ? await publicBiliMedia(identity.id, identity.part)
          : identity.platform === "xhs"
            ? await xhsMedia(identity.id, identity.page)
            : await publicPlayerMedia(
                identity.id,
                identity.platform,
                identity.platform === "douyin"
                  ? "https://open.douyin.com/player/video?vid=" + identity.id
                  : identity.page,
              );
  let url = new URL(source.url);

  for (let hop = 0; hop < 5 && isMediaUrl(url, identity.platform); hop++) {
    const response = await fetch(url, {
      redirect: "manual",
      headers: { "User-Agent": client, Referer: source.referrer },
    });
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next) {
      await response.body?.cancel();
      url = new URL(next, url);
      continue;
    }
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new VideoError("平台没有返回完整的视频文件，请稍后重试。");
    }
    const length = Number(response.headers.get("content-length"));
    const body = response.body;

    const safeName = source.name
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
      .trim()
      .slice(0, 70);
    const file = path.join(
      folder(),
      (identity.platform === "bili" ? "B站-" : "") +
        (safeName || identity.id) +
        "-" +
        randomUUID() +
        ".mp4",
    );
    const temp = file + ".part";
    await mkdir(folder(), { recursive: true });
    try {
      async function* chunks() {
        const reader = body.getReader();
        let size = 0;
        let header = Buffer.alloc(0);
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;

            if (header.length < 12) {
              header = Buffer.concat([header, value.subarray(0, 12 - header.length)]);
              if (header.length === 12 && header.toString("ascii", 4, 8) !== "ftyp")
                throw new VideoError("平台返回的文件不是 MP4。");
            }
            yield value;
          }
          if (size < 12 || (length && size !== length))
            throw new VideoError("下载未完成，请重试。");
        } finally {
          await reader.cancel().catch(() => {});
        }
      }
      await pipeline(chunks(), createWriteStream(temp, { flags: "wx" }));
      await rename(temp, file);
      return file;
    } finally {
      await rm(temp, { force: true });
    }
  }
  throw new VideoError("平台没有提供可保存的公开视频地址。");
}

export { VideoError };
