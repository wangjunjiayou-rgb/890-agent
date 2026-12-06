export function command(
  id: string,
  base: string,
  directory: string,
  args: string[],
  options?: { signal?: AbortSignal; onOutput?: (output: string) => void; timeout?: number },
): Promise<string>;
