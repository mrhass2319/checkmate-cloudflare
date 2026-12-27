import type { Document, Monitor } from "./types";

export type StatusPageMonitorGroup = {
  id: string;
  name: string | null;
  color: string | null;
  monitorIds: string[];
};

const orderedTagIds = (page: Document, monitors: Monitor[], tags: Document[]): string[] => {
  const available = new Map(tags.map(tag => [tag.id, tag]));
  const used = new Set(monitors.flatMap(monitor => monitor.tags || []));
  const hidden = new Set<string>(page.hiddenTagIds || []);
  const eligible = (tagId: string) => used.has(tagId) && !hidden.has(tagId) && available.has(tagId);
  const configured = [...new Set<string>(page.tagGroupOrder || [])].filter(eligible);
  const ordered = new Set(configured);
  const remaining = [...used].filter(tagId => eligible(tagId) && !ordered.has(tagId)).sort((a, b) => {
    const byName = String(available.get(a)!.name).localeCompare(String(available.get(b)!.name));
    return byName || a.localeCompare(b);
  });
  return [...configured, ...remaining];
};

export function groupStatusPageMonitors(
  page: Document,
  monitors: Monitor[],
  tags: Document[],
): { monitors: Monitor[]; groups: StatusPageMonitorGroup[] } {
  if (!page.groupMonitorsByTag) return { monitors, groups: [] };

  const tagIds = orderedTagIds(page, monitors, tags);
  const eligible = new Set(tagIds);
  const tagById = new Map(tags.map(tag => [tag.id, tag]));
  const members = new Map<string, string[]>(tagIds.map(tagId => [tagId, []]));
  const untagged: string[] = [];
  const visibleMonitors: Monitor[] = [];
  const showUntagged = (page.untaggedGroupPosition || "last") !== "hidden";

  for (const monitor of monitors) {
    const matching = (monitor.tags || []).filter(tagId => eligible.has(tagId));
    if (matching.length) {
      visibleMonitors.push(monitor);
      const destinations = page.showMonitorsInAllTagGroups ? matching : matching.slice(0, 1);
      for (const tagId of destinations) members.get(tagId)!.push(monitor.id);
    } else if (showUntagged) {
      visibleMonitors.push(monitor);
      untagged.push(monitor.id);
    }
  }

  const groups: StatusPageMonitorGroup[] = tagIds.filter(tagId => members.get(tagId)!.length).map(tagId => ({
    id: tagId,
    name: String(tagById.get(tagId)!.name),
    color: String(tagById.get(tagId)!.color),
    monitorIds: members.get(tagId)!,
  }));
  if (untagged.length) {
    const group = { id: "untagged", name: null, color: null, monitorIds: untagged };
    if (page.untaggedGroupPosition === "first") groups.unshift(group);
    else groups.push(group);
  }
  return { monitors: visibleMonitors, groups };
}
