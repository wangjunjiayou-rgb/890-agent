import { session } from "electron";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The Chromium network race uses abortable timers.
import { setTimeout as delay } from "node:timers/promises";
import { APIMART_ORIGINS, isApimartAuthChallenge } from "@t3tools/shared/apimartRoutes";

type Network = Pick<Electron.Session, "fetch">;
type Route = { origin: (typeof APIMART_ORIGINS)[number]; network: Network };
const networks = new Map<string, Promise<Network>>();
let previous: Route | undefined;
let previousUntil = 0;
const pendingSelections = new Map<string, Promise<Route>>();
export const apimartRouteUnavailable = new Error("No verified APIMart route.");

function network(name: string, proxy: Electron.ProxyConfig): Promise<Network> {
  let pending = networks.get(name);
  if (pending === undefined) {
    const transport = session.fromPartition(name, { cache: false });
    pending = transport.setProxy(proxy).then(() => transport);
    networks.set(name, pending);
    void pending.catch(() => networks.delete(name));
  }
  return pending;
}

function transports(env: NodeJS.ProcessEnv) {
  const entries = [
    network("agent890-apimart-system", { mode: "system" }),
    network("agent890-apimart-direct", { mode: "direct" }),
  ];
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy;
  if (proxy) {
    try {
      const url = new URL(proxy);
      if (["http:", "https:", "socks5:"].includes(url.protocol) && !url.username && !url.password) {
        entries.push(
          network("agent890-apimart-env-" + encodeURIComponent(url.protocol + "//" + url.host), {
            mode: "fixed_servers",
            proxyRules: url.protocol + "//" + url.host,
          }),
        );
      }
    } catch {
      /* The independent direct and system transports are still usable. */
    }
  }
  return entries;
}

async function probe(route: Route, signal: AbortSignal): Promise<Route> {
  const response = await route.network.fetch(route.origin + "/v1/responses", {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: "{}",
    signal,
  });
  if (
    response.status === 401 &&
    response.headers.get("content-type")?.startsWith("application/json")
  ) {
    const text = await response.text();
    if (isApimartAuthChallenge(response.status, response.headers.get("content-type"), text))
      return route;
  } else {
    await response.body?.cancel();
  }
  throw new Error("APIMart route did not return its authentication challenge.");
}

async function selectRoute(env: NodeJS.ProcessEnv) {
  const signal = AbortSignal.timeout(9000);
  const available = await Promise.allSettled(transports(env));
  const routes = available.flatMap((result) =>
    result.status === "fulfilled"
      ? APIMART_ORIGINS.map((origin) => ({ network: result.value, origin }))
      : [],
  );
  const cached = previous;
  if (
    cached &&
    performance.now() < previousUntil &&
    routes.some((r) => r.network === cached.network)
  ) {
    try {
      return await probe(cached, AbortSignal.any([signal, AbortSignal.timeout(2000)]));
    } catch {
      if (previous === cached) previous = undefined;
    }
  }
  signal.throwIfAborted();
  const race = new AbortController();
  try {
    const probeSignal = AbortSignal.any([signal, race.signal, AbortSignal.timeout(7000)]);
    previous = await Promise.any(
      routes.map(async (route) => {
        const rank = APIMART_ORIGINS.indexOf(route.origin);
        if (rank > 0) await delay(800 + 250 * (rank - 1), undefined, { signal: probeSignal });
        return probe(route, probeSignal);
      }),
    );
    previousUntil = performance.now() + 5 * 60_000;
    return previous;
  } finally {
    race.abort();
  }
}

/** Route discovery never includes credentials. A submitted request is forwarded exactly once. */
export async function fetchApimartPath(
  path: string,
  init: RequestInit,
  env: NodeJS.ProcessEnv,
): Promise<Response> {
  if (!path.startsWith("/v1/") || path.includes("\\")) throw new Error("Invalid APIMart path.");
  init.signal?.throwIfAborted();
  const signature = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || "";
  let pending = pendingSelections.get(signature);
  if (!pending) {
    pending = selectRoute(env).finally(() => pendingSelections.delete(signature));
    pendingSelections.set(signature, pending);
  }
  const route = await pending.catch(() => {
    throw apimartRouteUnavailable;
  });
  init.signal?.throwIfAborted();
  try {
    return await route.network.fetch(route.origin + path, {
      ...init,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
  } catch (error) {
    if (previous === route) previous = undefined;
    throw error;
  }
}
