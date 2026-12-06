import { describe, expect, it } from "vite-plus/test";
import { isMediaUrl, shareUrl, validPage, videoIdentity } from "./videoSource.ts";

describe("video share links", () => {
  it("reads copied share text and normalizes an HTTP short link", () => {
    expect(shareUrl("打开抖音 http://v.douyin.com/AbCd/ 看作品").href).toBe(
      "https://v.douyin.com/AbCd/",
    );
    expect(shareUrl("分享：https://b23.tv/abc，来自 B 站").pathname).toBe("/abc");
  });
  it("keeps episode selection and recognizes Douyin redirects", () => {
    expect(videoIdentity(new URL("https://www.bilibili.com/video/BV1GJ411x7h7/?p=2"))).toEqual({
      platform: "bili",
      id: "BV1GJ411x7h7",
      part: 2,
    });
    expect(
      videoIdentity(new URL("https://www.iesdouyin.com/share/video/7587074832588655881/")),
    ).toEqual({
      platform: "douyin",
      id: "7587074832588655881",
    });
  });
  it("preserves Xiaohongshu share parameters and distinguishes Channels cards from media", () => {
    const id = "0123456789abcdef01234567";
    const xhs = videoIdentity(
      shareUrl("笔记 https://www.xiaohongshu.com/explore/" + id + "?xsec_token=test"),
    );
    expect(xhs?.page).toBe("https://www.xiaohongshu.com/discovery/item/" + id + "?xsec_token=test");
    expect(videoIdentity(shareUrl("https://weixin.qq.com/sph/Example"))?.page).toBe(
      "https://channels.weixin.qq.com/finder-preview/pages/sph?id=Example",
    );
    expect(videoIdentity(shareUrl("https://finder.video.qq.com/example.mp4"))?.media).toBe(
      "https://finder.video.qq.com/example.mp4",
    );
  });
  it("rejects unrelated pages, redirects and non-platform media", () => {
    for (const url of [
      "https://v.douyin.com.example.org/x",
      "https://b23.tv@127.0.0.1/x",
      "https://b23.tv:8080/x",
    ]) {
      expect(() => shareUrl(url)).toThrow();
      expect(validPage(new URL(url))).toBe(false);
    }
    expect(isMediaUrl(new URL("https://cdn.douyinvod.com/video"), "douyin")).toBe(true);
    expect(isMediaUrl(new URL("http://cdn.douyinvod.com/video"), "douyin")).toBe(false);
    expect(isMediaUrl(new URL("https://localhost/movie.mp4"), "bili")).toBe(false);
  });
});
