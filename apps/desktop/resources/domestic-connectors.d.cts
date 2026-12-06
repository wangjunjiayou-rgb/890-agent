type ConnectorCredential = { secret: string; appId?: string };
export function credential(id: string, appId: string, input: string): ConnectorCredential;
export function probe(id: string, c: ConnectorCredential): Promise<number>;
export function exchangeKdocs(code: string, signal: AbortSignal): Promise<string | undefined>;
export function authorizationCode(): string;
