import { assertServerRuntime, ConfigError } from "@bawabajs/core";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("assertServerRuntime", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("passes on a server runtime, which has no DOM document and no importScripts", () => {
    expect(() => assertServerRuntime("fawry")).not.toThrow();
  });

  it("refuses to run with secret keys where a DOM document exists", () => {
    vi.stubGlobal("document", {});

    expect(() => assertServerRuntime("fawry")).toThrow(ConfigError);
    expect(() => assertServerRuntime("fawry")).toThrow(expect.objectContaining({ code: "config_invalid", gateway: "fawry" }));
  });

  it("refuses to run in a browser Web Worker or Service Worker, which has importScripts but no document", () => {
    vi.stubGlobal("importScripts", () => undefined);

    expect(() => assertServerRuntime("fawry")).toThrow(ConfigError);
  });
});
