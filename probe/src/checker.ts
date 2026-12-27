import * as net from "node:net";
import * as dns from "node:dns";
import { Resolver } from "node:dns/promises";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import Dockerode from "dockerode";
import { GameDig, games } from "gamedig";
import got from "got";
import jmespath from "jmespath";
import ping from "ping";
import WebSocket from "ws";
import { HttpProvider } from "@/service/networkProviders/HttpProvider.js";
import { AdvancedMatcher } from "@/service/networkProviders/AdvancedMatcher.js";
import { PingProvider } from "@/service/networkProviders/PingProvider.js";
import { PortProvider } from "@/service/networkProviders/PortProvider.js";
import { GameProvider } from "@/service/networkProviders/GameProvider.js";
import { GrpcProvider } from "@/service/networkProviders/GrpcProvider.js";
import { DNSProvider } from "@/service/networkProviders/DNSProvider.js";
import { WebSocketProvider } from "@/service/networkProviders/WebSocketProvider.js";
import { HardwareProvider } from "@/service/networkProviders/HardwareProvider.js";
import { DockerProvider } from "@/service/networkProviders/DockerProvider.js";
import type { ILogger } from "@/utils/logger/logger.js";
import type { Monitor } from "@/domain/monitors/monitor.type.js";

const quietLogger: ILogger = {
  child: () => quietLogger,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const http = new HttpProvider(got.extend({}), new AdvancedMatcher(jmespath));
const providers = {
  http,
  hardware: new HardwareProvider(http),
  ping: new PingProvider(ping, net),
  port: new PortProvider(net),
  game: new GameProvider(quietLogger, GameDig),
  grpc: new GrpcProvider(grpc, protoLoader),
  dns: new DNSProvider(() => new Resolver()),
  websocket: new WebSocketProvider(WebSocket),
  docker: new DockerProvider(quietLogger, Dockerode, { decrypt: value => value }, http),
};

function proxyUrl(proxy: any): string | undefined {
  if (!proxy) return undefined;
  if (!["http", "https"].includes(proxy.protocol)) throw new Error("Only HTTP(S) proxies are supported");
  const url = new URL(`${proxy.protocol}://${proxy.host}:${proxy.port}`);
  if (proxy.username) url.username = proxy.username;
  if (proxy.password) url.password = proxy.password;
  return url.toString();
}
function redact(message: unknown, secrets: unknown[]): string {
  let value = String(message || "Check failed").slice(0, 4000);
  for (const secret of secrets) if (typeof secret === "string" && secret.length >= 4) value = value.split(secret).join("[REDACTED]");
  return value.replace(/([?&](?:key|token|password|secret)=)[^&\s]+/gi, "$1[REDACTED]");
}

export async function executeCheck(input: { monitor: Monitor; proxy?: any; pagespeedApiKey?: string }) {
  const { monitor } = input;
  let provider: any = providers[monitor.type as keyof typeof providers];
  let target = monitor;
  if (monitor.type === "pagespeed") {
    provider = http;
    const url = new URL("https://pagespeedonline.googleapis.com/pagespeedonline/v5/runPagespeed");
    url.searchParams.set("url", monitor.url);
    url.searchParams.set("strategy", monitor.strategy || "desktop");
    for (const category of ["seo", "accessibility", "best-practices", "performance"]) url.searchParams.append("category", category);
    if (input.pagespeedApiKey) url.searchParams.set("key", input.pagespeedApiKey);
    target = { ...monitor, url: url.toString(), secret: undefined, useAdvancedMatching: false, jsonPath: undefined, expectedValue: undefined, matchMethod: undefined };
  }
  if (!provider) throw new Error(`Unsupported monitor type: ${monitor.type}`);
  try {
    const result = await provider.handle(target, { proxyUrl: proxyUrl(input.proxy), dockerTlsKey: monitor.dockerTlsKey });
    return { ...result, message: redact(result.message, [monitor.secret, input.pagespeedApiKey, input.proxy?.password]) };
  } catch (error) {
    return {
      monitorId: monitor.id, teamId: monitor.teamId, type: monitor.type, status: false, code: 5000,
      message: redact(error instanceof Error ? error.message : "Protocol check failed", [monitor.secret, input.pagespeedApiKey, input.proxy?.password]),
      responseTime: 0, payload: null,
    };
  }
}

export function supportedGames() { return games; }
