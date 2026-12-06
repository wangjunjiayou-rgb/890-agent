import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SkillLibraryEntry } from "./SkillLibraryEntry";

it("opens the skills page from the sidebar without a dialog", async () => {
  const onOpen = vi.fn();
  await using screen = await render(
    <SidebarProvider>
      <SkillLibraryEntry onOpen={onOpen} />
    </SidebarProvider>,
  );
  await screen.getByRole("button", { name: "Skill library" }).click();
  expect(onOpen).toHaveBeenCalledOnce();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});
