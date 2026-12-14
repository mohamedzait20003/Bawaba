import { assertServerRuntime, ConfigError } from "@bawabajs/core";
import { afterEach, describe, expect, it } from "vitest";

const scope = globalThis as { document?: unknown };

describe("assertServerRuntime", () => {
  afterEach(() => {
    delete scope.document;
  });

  it("passes on a server runtime, which has no DOM document", () => {
    expect(() => assertServerRuntime("fawry")).not.toThrow();
  });

  it("refuses to run with secret keys where a DOM document exists", () => {
    scope.document = {};

    expect(() => assertServerRuntime("fawry")).toThrow(ConfigError);
    expect(() => assertServerRuntime("fawry")).toThrow(expect.objectContaining({ code: "config_invalid", gateway: "fawry" }));
  });
});
