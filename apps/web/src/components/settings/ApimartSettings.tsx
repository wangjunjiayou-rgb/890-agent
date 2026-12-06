import type { DesktopBridge } from "@t3tools/contracts";
import { FirstChatTip, guideStep, setGuideStep, useGuideStep } from "../FirstChatGuide";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

type Api = NonNullable<DesktopBridge["apimart"]>;
type TestResult = Awaited<ReturnType<Api["test"]>>;

export function ApimartSettings({ api }: { api: Api }) {
  const navigate = useNavigate();
  const step = useGuideStep();
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders);
  const input = useRef<HTMLInputElement>(null);
  const [configured, setConfigured] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<TestResult | "storage" | null>(null);
  useEffect(() => {
    let active = true;
    void api.isConfigured().then(
      (saved) => {
        if (active) setConfigured(saved);
      },
      () => {
        if (active) setResult("storage");
      },
    );
    return () => {
      active = false;
    };
  }, [api]);

  function openHome() {
    if (guideStep() !== 2 || !input.current) return;
    setGuideStep(3);
    void navigate({ to: "/", replace: true });
  }
  async function saveKey() {
    const field = input.current;
    if (!field || !field.reportValidity()) return;
    setPending(true);
    try {
      await api.save(field.value);
      field.value = "";
      setConfigured(true);
      setResult(null);
      if (environmentId) void refreshProviders({ environmentId, input: {} });
      openHome();
    } catch {
      setResult("storage");
    } finally {
      setPending(false);
    }
  }

  async function testKey() {
    setPending(true);
    try {
      setResult(await api.test());
    } catch {
      setResult("storage");
    } finally {
      setPending(false);
    }
  }

  let status = configured ? gt("API key saved") : gt("API key required");
  if (result === "storage") status = gt("Check the key and your system credential store.");
  else if (result?.status === "connected") status = gt("Connected to GPT-6 Luna");
  else if (result?.status === "network")
    status = gt("Connection failed. Check your network or proxy.");
  else if (result?.status === "http")
    status = `模型服务连接失败（HTTP ${result.httpStatus ?? 0}）。`;
  else if (result?.status === "invalid")
    status = "模型服务未返回完整响应。";
  else if (result?.status === "missing") status = gt("API key required");

  return (
    <SettingsPageContainer>
      <SettingsSection title="模型服务" id="apimart-key">
        <div data-first-chat="2" className="space-y-3 p-4">
          <label className="block text-sm font-medium" htmlFor="apimart-key-input">
            访问密钥
          </label>
          <p className="text-xs text-muted-foreground">
            {gt("Saved in this device’s system credential store.")}
          </p>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void saveKey();
            }}
          >
            <Input
              ref={input}
              id="apimart-key-input"
              nativeInput
              type="password"
              autoComplete="new-password"
              maxLength={4096}
              pattern="\S+"
              required
              className="min-w-36 flex-1"
            />
            <Button type="submit" disabled={pending}>
              {gt("Save")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!configured || pending}
              onClick={() => void testKey()}
            >
              {gt("Test connection")}
            </Button>
            {step === 2 && configured ? <Button type="button" variant="ghost" disabled={pending} onClick={openHome}>使用已保存的密钥</Button> : null}
          </form>
          <p role="status" className="text-sm text-muted-foreground">
            {pending ? gt("Working…") : status}
          </p>
        </div>
      </SettingsSection>
      {window.desktopBridge?.canvas && (
        <SettingsSection title="画布存储" id="canvas-storage">
          <div className="p-4">
            <Button type="button" variant="outline" onClick={() => void window.desktopBridge?.canvas?.("storage")}>管理素材存储位置和缓存</Button>
          </div>
        </SettingsSection>
      )}
      {step === 2 ? <FirstChatTip current={2} /> : null}
    </SettingsPageContainer>
  );
}
