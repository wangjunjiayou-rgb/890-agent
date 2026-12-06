// Isolated internal previews use their own system keyring account.
export function apimartCredentialAccount(env: NodeJS.ProcessEnv): string {
  return env.AGENT890_TEST_PROFILE ? `preview-${env.AGENT890_TEST_PROFILE}` : "development";
}

export const APIMART_ORIGINS = [
  "https://api.aiuxu.com",
  "https://api.apib.ai",
  "https://api.aishuch.com",
  "https://api.apimart.ai",
] as const;

export function isApimartAuthChallenge(status: number, contentType: string | null, body: string) {
  if (status !== 401 || !contentType?.toLowerCase().startsWith("application/json")) return false;
  try {
    const error = JSON.parse(body)?.error;
    return error?.type === "apimart_error" && /^invalid api key\b/i.test(error.message);
  } catch {
    return false;
  }
}

/** An ephemeral loopback listener owned by this desktop process. */
export function isApimartGatewayBaseUrl(value: string | undefined): value is string {
  if (!value || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(value)) return false;
  try {
    return Boolean(new URL(value).port);
  } catch {
    return false;
  }
}

export function apimartNoProxy(env: NodeJS.ProcessEnv): string {
  const existing = [env.NO_PROXY ?? "", env.no_proxy ?? ""].flatMap((value) =>
    value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
  );
  return [...new Set([...existing, "127.0.0.1", "localhost", "::1"])].join(",");
}
