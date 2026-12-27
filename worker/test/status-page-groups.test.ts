import { describe, expect, it } from "vitest";
import { groupStatusPageMonitors } from "../src/status-page-groups";
import type { Document, Monitor } from "../src/types";

const monitor = (id: string, tags: string[] = []): Monitor => ({ id, name: id, tags } as Monitor);
const tag = (id: string, name = id): Document => ({ id, name, color: "#13715B", createdAt: "", updatedAt: "" });
const page = (value: Record<string, unknown>): Document => ({ id: "page", createdAt: "", updatedAt: "", ...value });

describe("status-page tag grouping", () => {
  it("preserves the existing flat list when grouping is disabled", () => {
    const monitors = [monitor("a", ["frontend"]), monitor("b")];
    expect(groupStatusPageMonitors(page({}), monitors, [tag("frontend")])).toEqual({ monitors, groups: [] });
  });

  it("orders sections, uses the first visible tag, and places untagged monitors last", () => {
    const monitors = [
      monitor("a", ["frontend"]),
      monitor("b", ["backend", "frontend"]),
      monitor("c"),
      monitor("d", ["internal"]),
    ];
    const result = groupStatusPageMonitors(page({
      groupMonitorsByTag: true,
      tagGroupOrder: ["backend", "frontend", "internal"],
      hiddenTagIds: ["internal"],
      untaggedGroupPosition: "last",
    }), monitors, [tag("frontend", "Frontend"), tag("backend", "Backend"), tag("internal", "Internal")]);
    expect(result.monitors.map(item => item.id)).toEqual(["a", "b", "c", "d"]);
    expect(result.groups).toEqual([
      { id: "backend", name: "Backend", color: "#13715B", monitorIds: ["b"] },
      { id: "frontend", name: "Frontend", color: "#13715B", monitorIds: ["a"] },
      { id: "untagged", name: null, color: null, monitorIds: ["c", "d"] },
    ]);
  });

  it("can show multi-tag monitors in every matching section without duplicating overall status", () => {
    const result = groupStatusPageMonitors(page({
      groupMonitorsByTag: true,
      showMonitorsInAllTagGroups: true,
    }), [monitor("shared", ["frontend", "backend"])], [tag("frontend"), tag("backend")]);
    expect(result.monitors.map(item => item.id)).toEqual(["shared"]);
    expect(result.groups.map(group => group.monitorIds)).toEqual([["shared"], ["shared"]]);
  });

  it("can put untagged monitors first or omit them from the public payload", () => {
    const monitors = [monitor("tagged", ["frontend"]), monitor("untagged")];
    const first = groupStatusPageMonitors(page({ groupMonitorsByTag: true, untaggedGroupPosition: "first" }), monitors, [tag("frontend")]);
    expect(first.groups.map(group => group.id)).toEqual(["untagged", "frontend"]);
    const hidden = groupStatusPageMonitors(page({ groupMonitorsByTag: true, untaggedGroupPosition: "hidden" }), monitors, [tag("frontend")]);
    expect(hidden.monitors.map(item => item.id)).toEqual(["tagged"]);
    expect(hidden.groups.map(group => group.id)).toEqual(["frontend"]);
  });
});
