import "~/index.css";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { DomesticSkillRow } from "./DomesticSkillRow";

it("offers a single PPT entry and lets an installed skill be used from its management dialog", async () => {
  const use = vi.fn();
  await using screen = await render(
    <DomesticSkillRow
      id="presentation"
      state={{ id: "presentation", installed: "1.0.0", latest: "1.0.0", progress: -1 }}
      onUse={use}
    />,
  );
  await expect.element(screen.getByText("一键做 PPT", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "管理" }).click();
  await expect.element(page.getByRole("button", { name: "卸载技能" })).toBeVisible();
  await page.getByRole("button", { name: "添加到聊天" }).click();
  expect(use).toHaveBeenCalledOnce();
});
it("offers a download for a clean profile", async () => {
  await using screen = await render(
    <DomesticSkillRow
      id="shop-report"
      state={{ id: "shop-report", installed: "", latest: "1.0.0", progress: -1 }}
      onUse={() => {}}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "下载" })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "管理" })).not.toBeInTheDocument();
});
