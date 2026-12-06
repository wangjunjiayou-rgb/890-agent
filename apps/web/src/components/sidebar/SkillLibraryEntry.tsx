import { useGT } from "gt-react";
import { BookOpenIcon } from "lucide-react";
import { SidebarMenuButton } from "../ui/sidebar";
import { useLocation } from "@tanstack/react-router";

export function SkillLibraryEntry({ onOpen }: { onOpen: () => void }) {
  const gt = useGT();
  const active = useLocation({ select: (location) => location.pathname === "/skills" });
  return (
    <SidebarMenuButton type="button" className="gap-2 px-2" isActive={active} onClick={onOpen}>
      <BookOpenIcon className="size-4 text-(--sidebar-icon-color)" />
      <span>{gt("Skill library")}</span>
    </SidebarMenuButton>
  );
}
