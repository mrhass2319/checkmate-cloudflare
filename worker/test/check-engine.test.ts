import { describe, expect, it } from "vitest";
import { maintenanceActive, matches, snapshot } from "../src/check-engine";
import type { Check, Monitor } from "../src/types";

describe("check scheduling", () => {
  it("matches RE2 expressions on the Worker without truncating inspected input", () => {
    const monitor = { matchMethod: "regex", useAdvancedMatching: true, expectedValue: "^service (ok|ready)$" } as Monitor;
    expect(matches(monitor, null, "service ready")).toEqual({ ok: true });
    expect(matches(monitor, null, "service down").ok).toBe(false);
    expect(matches(monitor, null, "x".repeat(16_385)).message).toContain("limit exceeded");
    expect(matches({ ...monitor, expectedValue: "(?=ready)" }, null, "ready").message).toBe("Invalid RE2 expression");
  });
  it("handles one-time and recurring maintenance windows", () => {
    const base = { active: true, start: "2026-01-01T00:00:00.000Z", end: "2026-01-01T01:00:00.000Z" };
    expect(maintenanceActive(base, new Date("2026-01-01T00:30:00Z"))).toBe(true);
    expect(maintenanceActive(base, new Date("2026-01-02T00:30:00Z"))).toBe(false);
    expect(maintenanceActive({ ...base, repeat: 1, durationUnit: "days" }, new Date("2026-01-03T00:30:00Z"))).toBe(true);
    expect(maintenanceActive({ ...base, repeat: 1, durationUnit: "days" }, new Date("2026-01-03T01:30:00Z"))).toBe(false);
    expect(maintenanceActive({ ...base, end: base.start }, new Date("2026-01-01T00:00:00Z"))).toBe(false);
  });

  it("bounds monitor snapshots to fields needed by the UI", () => {
    const check: Check = {
      id: "check", metadata: { monitorId: "monitor", teamId: "team", type: "http" },
      status: true, statusCode: 200, message: "OK", responseTime: 12,
      createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
    };
    (check as any).secret = "must-not-persist";
    const { secret: _secret, ...expected } = check as Check & { secret: string };
    expect(snapshot(check)).toEqual(expected);
    expect(JSON.stringify(snapshot(check))).not.toContain("must-not-persist");
  });
});
