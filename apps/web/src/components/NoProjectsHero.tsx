import { workspaceAreaProps } from "../lib/workspaceFocus";
import { T, useGT } from "gt-react";
import { MessageSquareDashedIcon, PlusIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import { useEffect } from "react";
import { FirstChatTip, guideStep, guideUnseen, setGuideStep, useGuideStep } from "./FirstChatGuide";
import { is890Desktop, isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../state/environments";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoProjectsHero({ firstVisit }: { firstVisit: boolean }) {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt("Home"));
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);

  const step = useGuideStep();
  useEffect(() => {
    if (!is890Desktop) return;
    if (guideStep() === 2) setGuideStep(1);
    if (!firstVisit || !guideUnseen() || guideStep()) return;
    let active = true;
    void window.desktopBridge?.apimart?.isConfigured().then((configured) => {
      if (active && !guideStep() && guideUnseen()) setGuideStep(configured ? 0 : 1);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [firstVisit]);

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty size="hero" className="flex-1">
          <div className="w-full max-w-lg px-8 py-12">
            <EmptyHeader className="max-w-none">
              <EmptyTitle>
                <T>What should we work on?</T>
              </EmptyTitle>
              <EmptyDescription>
                {scratchTargetEnvironmentId === null
                  ? gt("Add a project to start your first thread.")
                  : gt("Add a project, or start without one.")}
              </EmptyDescription>
              <div className="mt-6 flex justify-center gap-2">
                <Button size="sm" onClick={() => openCommandPalette({ open: "add-project" })}>
                  <PlusIcon className="size-4" />
                  {gt("Choose a project")}
                </Button>
                {scratchTargetEnvironmentId === null ? null : (
                  <Button
                    size="sm"
                    variant="outline"
                    data-first-chat="3"
                    onClick={() => void startScratchThread(scratchTargetEnvironmentId, () => {
                      if (guideStep() === 3) setGuideStep(0);
                    })}
                  >
                    <MessageSquareDashedIcon className="size-4" />
                    {gt("New thread")}
                  </Button>
                )}
              </div>
            </EmptyHeader>
          </div>
        </Empty>
        {step === 1 || (step === 3 && scratchTargetEnvironmentId) ? <FirstChatTip current={step} /> : null}
      </div>
    </SidebarInset>
  );
}
