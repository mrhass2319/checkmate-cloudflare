import type { ProbeResult } from "./check-engine";
import { discardResponse, publicHttpsEndpoint, readLookupBody } from "./public-lookup-http";

const HEALTH_PATH = "grpc.health.v1.Health/Check";
const MIME = "application/grpc-web+proto";

function requestFrame(service: string): Uint8Array<ArrayBuffer> {
  const name = new TextEncoder().encode(service);
  if (!name.length) return new Uint8Array(5);
  const length = name.length < 128 ? [name.length] : [(name.length & 127) | 128, name.length >> 7];
  const request = new Uint8Array(6 + length.length + name.length);
  new DataView(request.buffer).setUint32(1, request.length - 5);
  request[5] = 10;
  request.set(length, 6);
  request.set(name, 6 + length.length);
  return request;
}

function healthResult(message: Uint8Array, headerStatus: string | null): boolean {
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  let health: number | undefined, grpcStatus = headerStatus;
  for (let offset = 0; offset < message.length;) {
    if (message.length - offset < 5) throw new Error("Truncated gRPC-Web frame");
    const flags = message[offset];
    const length = view.getUint32(offset + 1);
    offset += 5;
    if (length > message.length - offset) throw new Error("Truncated gRPC-Web payload");
    const frame = message.subarray(offset, offset + length);
    offset += length;
    if (flags === 0x80 && offset === message.length) {
      const trailers = new TextDecoder().decode(frame).split("\r\n");
      const status = trailers.filter(line => /^grpc-status:/i.test(line));
      if (status.length !== 1 || grpcStatus !== null) throw new Error("Ambiguous gRPC-Web status");
      grpcStatus = status[0]!.slice("grpc-status:".length).trim();
    } else if (flags === 0 && health === undefined && (length === 0 || (length === 2 && frame[0] === 8 && frame[1]! <= 3))) {
      health = length ? frame[1] : 0;
    } else {
      throw new Error("Unsupported gRPC-Web response frame");
    }
  }
  if (!grpcStatus || !/^\d+$/.test(grpcStatus)) throw new Error("Missing gRPC-Web status");
  if (grpcStatus !== "0") return false;
  if (health === undefined) throw new Error("Missing gRPC-Web health response");
  return health === 1;
}

export async function checkGrpcWeb(target: string, port: number | undefined, service = ""): Promise<ProbeResult> {
  const started = Date.now();
  const result = (status: boolean, message: string, peerResponded = false) => ({ status, code: status ? 200 : 5000, responseTime: Date.now() - started, message, peerResponded });
  let peerResponded = false;
  try {
    if (service.length > 500) return result(false, "gRPC service name is too long");
    const base = publicHttpsEndpoint(target);
    if (!base.port && port && port !== 443) base.port = String(port);
    base.pathname = `${base.pathname.replace(/\/$/, "")}/${HEALTH_PATH}`;
    const response = await fetch(base.href, {
      method: "POST",
      headers: { "Content-Type": MIME, Accept: MIME, "X-Grpc-Web": "1" },
      body: requestFrame(service),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    peerResponded = true;
    if (!response.ok || response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== MIME) {
      discardResponse(response);
      return result(false, "Endpoint did not return a binary gRPC-Web response", true);
    }
    return healthResult(await readLookupBody(response, 16_384), response.headers.get("grpc-status"))
      ? result(true, "gRPC service healthy (SERVING)", true)
      : result(false, "gRPC service did not report SERVING", true);
  } catch {
    return result(false, peerResponded ? "Invalid gRPC-Web health response" : "Could not reach the public gRPC-Web endpoint", peerResponded);
  }
}
