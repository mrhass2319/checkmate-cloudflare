import { expect, it } from "vitest";
import { normalizeCaptureDocker } from "../src/capture-docker";

it("preserves Docker healthcheck semantics and does not mistake a failed collection for an empty host", () => {
  const result = normalizeCaptureDocker({
    data: [
      { container_id: "one", status: "running", health: { source: "container_health_check", healthy: false } },
      { container_id: "two", status: "exited", health: { source: "state", healthy: false } },
    ],
  });
  expect(result.summary).toEqual({ total: 2, running: 1, stopped: 1, unhealthy: 1 });
  expect(result.containers[1]).toMatchObject({ name: "two", health: "none", running: false });
  expect(() => normalizeCaptureDocker({ data: null, errors: [{ metric: ["docker.container.list"] }] })).toThrow("could not list");
});
