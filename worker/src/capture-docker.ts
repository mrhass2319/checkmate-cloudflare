import { z } from "zod";

const row = z.object({
  container_id: z.string().min(1).max(128),
  container_name: z.string().max(512).nullish(),
  base_image: z.string().max(2048).nullish(),
  status: z.string().min(1).max(32),
  started_at: z.number().nonnegative().max(253_402_300_799).nullish(),
  health: z.object({ source: z.string(), healthy: z.boolean() }).nullish(),
  stats: z.object({
    cpu_percent: z.number(), memory_usage: z.number().nonnegative(), memory_limit: z.number().nonnegative(), memory_percent: z.number(),
  }).nullish(),
  exposed_ports: z.array(z.object({ port: z.coerce.number().int().min(1).max(65535), protocol: z.enum(["tcp", "udp", "sctp"]) })).max(128).nullish(),
});
const capture = z.object({
  data: z.array(row).max(256).nullable(),
  errors: z.array(z.object({ metric: z.array(z.string()).max(32) })).max(128).nullish(),
});

export function normalizeCaptureDocker(payload: unknown) {
  const parsed = capture.safeParse(payload);
  if (!parsed.success) throw new Error("Capture returned invalid or oversized Docker metrics");
  if (parsed.data.errors?.some(error => error.metric.some(metric => metric === "docker.client" || metric === "docker.container.list"))) {
    throw new Error("Capture could not list Docker containers");
  }
  const containers = (parsed.data.data ?? []).map(container => {
    const state = container.status;
    const stats = state === "running" ? container.stats : undefined;
    return {
      id: container.container_id, name: container.container_name || container.container_id.slice(0, 12), image: container.base_image,
      state, status: state, running: state === "running",
      health: container.health?.source === "container_health_check" ? container.health.healthy ? "healthy" : "unhealthy" : "none",
      startedAt: container.started_at ? new Date(container.started_at * 1000).toISOString() : undefined,
      ports: (container.exposed_ports ?? []).map(port => ({ privatePort: port.port, protocol: port.protocol })),
      ...(stats ? { cpuPct: stats.cpu_percent / 100, memoryUsedBytes: stats.memory_usage, memoryLimitBytes: stats.memory_limit, memoryPct: stats.memory_percent / 100 } : {}),
    };
  });
  return {
    containers,
    summary: {
      total: containers.length,
      running: containers.filter(container => container.running).length,
      stopped: containers.filter(container => container.state === "exited" || container.state === "dead").length,
      unhealthy: containers.filter(container => container.health === "unhealthy").length,
    },
  };
}
