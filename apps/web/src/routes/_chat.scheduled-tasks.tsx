import { createFileRoute, redirect } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { ScheduledTasksSettings } from "../components/settings/ScheduledTasksSettings";
import { validateScheduledTasksSearch } from "../components/settings/scheduledTasksSettings.logic";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { validateSettingsScopeSearch } from "../components/settings/settingsScope";
import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { is890Desktop } from "../env";

export const Route = createFileRoute("/_chat/scheduled-tasks")({
  beforeLoad: () => {
    if (!is890Desktop) throw redirect({ to: "/" });
  },
  validateSearch: (raw) => ({
    ...validateSettingsScopeSearch(raw),
    ...validateScheduledTasksSearch(raw),
  }),
  component: ScheduledTasksPage,
});

function ScheduledTasksPage() {
  const gt = useGT();
  const back = useNavigateToMainApp();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <SidebarInset className="h-dvh min-h-0">
      <WorkspacePageHeader electron>
        <Button
          variant="ghost"
          size="icon-sm"
          className="no-drag"
          aria-label="返回聊天"
          onClick={() => void back()}
        >
          <ArrowLeftIcon className="size-4" />
        </Button>
        <span className="text-sm">{gt("Scheduled tasks")}</span>
      </WorkspacePageHeader>
      <SettingsScopeProvider search={search} onChange={(next) => void navigate({ search: next })}>
        <ScheduledTasksSettings {...search} pagePath="/scheduled-tasks" />
      </SettingsScopeProvider>
    </SidebarInset>
  );
}
