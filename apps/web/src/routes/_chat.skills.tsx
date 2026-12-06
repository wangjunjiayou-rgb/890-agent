import { createFileRoute, redirect } from "@tanstack/react-router";
import { SkillLibraryPage } from "../components/SkillLibraryPage";
import { is890Desktop } from "../env";

export const Route = createFileRoute("/_chat/skills")({
  validateSearch: (search): { section?: "connectors" } =>
    search.section === "connectors" ? { section: "connectors" } : {},
  beforeLoad: () => {
    if (!is890Desktop) throw redirect({ to: "/" });
  },
  component: SkillsRoute,
});

function SkillsRoute() {
  const { section } = Route.useSearch();
  return <SkillLibraryPage key={section ?? "skills"} showConnected={section === "connectors"} />;
}
