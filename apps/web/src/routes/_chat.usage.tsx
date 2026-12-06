import { createFileRoute, redirect } from "@tanstack/react-router";
import { is890Desktop } from "../env";

import { UsagePage } from "../components/usage/UsagePage";

export const Route = createFileRoute("/_chat/usage")({
  beforeLoad: () => {
    if (is890Desktop) throw redirect({ to: "/", replace: true });
  },
  component: UsagePage,
});
