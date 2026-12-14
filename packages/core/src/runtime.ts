import { ConfigError } from "./errors.js";

// Browsers expose a DOM document; Node, Bun, Deno, Workers and Edge runtimes don't.
export function assertServerRuntime(gateway: string): void {
  if ((globalThis as { document?: unknown }).document !== undefined) {
    throw new ConfigError("Secret keys must stay on the server: this client refuses to run in a browser", { gateway });
  }
}
