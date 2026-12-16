import { ConfigError } from "./errors.js";

// A browser window has a DOM document and a browser worker has importScripts; Node, Bun, Deno, Cloudflare Workers
// and Vercel Edge have neither. Tests running under jsdom or happy-dom look like a browser, so they are refused too.
export function assertServerRuntime(gateway: string): void {
  const scope = globalThis as { document?: unknown; importScripts?: unknown };

  if (scope.document !== undefined || typeof scope.importScripts === "function") {
    throw new ConfigError("Secret keys must stay on the server: this client refuses to run in a browser", { gateway });
  }
}
