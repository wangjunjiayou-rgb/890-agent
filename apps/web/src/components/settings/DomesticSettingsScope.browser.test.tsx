import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { searchSettings } from "./settingsSearch";
import { SettingsScopeSentence } from "./SettingsScopeSentence";

let pathname = "/settings/keybindings";
let project: string | null = null;
const selectScope = vi.fn();

vi.mock(import("../../env"), async (original) => ({ ...(await original()), is890Desktop: true }));
vi.mock(import("./useRenderedSettingsPathname"), () => ({
  useRenderedSettingsPathname: () => pathname,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useOptionalSettingsScope: (() => ({
    scope: project ? { kind: "project", group: { displayName: project } } : { kind: "all" },
    search: {},
    selectScope,
  })) as never,
}));

it.each([
  "keybindings", "threads", "worktrees", "projects", "archived", "labs", "scheduled-tasks",
  "browser", "devices", "maintenance", "api", "general", "access",
])(
  "omits the global project dropdown from domestic settings/%s",
  async (page) => {
    project = null;
    pathname = `/settings/${page}`;
    await using screen = await render(<SettingsScopeSentence />);
    await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  },
);


it("shows the chosen project and returns to the project list", async () => {
  pathname = "/settings/projects";
  project = "临时";
  await using screen = await render(<SettingsScopeSentence />);
  expect(screen.container.textContent).toContain(project);
  await screen.getByRole("button", { name: "Projects" }).click();
  expect(selectScope).toHaveBeenCalledWith({});
});

it("finds file changes without offering subscription or remote PR settings", () => {
  expect(searchSettings("file changes").map((item) => item.id)).toContain("proactive-panels");
  for (const query of ["ghq", "usage quota", "pull request merge", "pull request links"]) {
    expect(searchSettings(query)).toEqual([]);
  }
});
