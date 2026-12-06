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
  await expect.element(screen.getByText("一份材料，变身整套汇报 PPT", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "已添加" })).toBeVisible();
  await screen.getByRole("button", { name: "管理" }).click();
  await expect.element(page.getByRole("button", { name: "移除技能" })).toBeVisible();
  await page.getByRole("button", { name: "添加到聊天" }).click();
  expect(use).toHaveBeenCalledOnce();
});
it("opens the description before adding a skill", async () => {
  await using screen = await render(
    <DomesticSkillRow
      id="shop-report"
      state={{ id: "shop-report", installed: "", latest: "1.0.0", progress: -1 }}
      onUse={() => {}}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "添加", exact: true })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "管理" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "查看店铺业绩一眼看透，账能追到原单详情" }).click();
  const dialog = page.getByRole("dialog", { name: "店铺业绩一眼看透，账能追到原单" });
  await expect.element(dialog.getByRole("heading", { name: "技能的作用" })).toBeVisible();
  await expect.element(dialog.getByRole("heading", { name: "主要功能" })).toBeVisible();
  await expect.element(dialog.getByText("明细核对", { exact: true })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "添加", exact: true })).toBeEnabled();
});
