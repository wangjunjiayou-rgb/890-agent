import { createFileRoute, Navigate } from "@tanstack/react-router";
import { ApimartSettings } from "../components/settings/ApimartSettings";

export const Route = createFileRoute("/_chat/settings/api")({
  component: ApiSettingsRoute,
});

function ApiSettingsRoute() {
  const api = window.desktopBridge?.apimart;
  if (!api) return <Navigate to="/settings/general" replace />;
  return <ApimartSettings api={api} />;
}
