import type { Monitor, MonitorType } from "@/domain/monitors/monitor.type.js";
export const NETWORK_ERROR = 5000;
export interface MonitorStatusResponse<T = any> {
  monitorId: string;
  teamId: string;
  type: MonitorType;
  status: boolean;
  code: number;
  message: string;
  peerResponded?: boolean;
  responseTime?: number;
  payload?: T | string | null;
  timings?: any;
  extracted?: unknown;
}
export type HttpStatusPayload = any;
export type PingStatusPayload = any;
export type PageSpeedStatusPayload = any;
export type HardwareStatusPayload = any;
export type DockerStatusPayload = any;
export type PortStatusPayload = any;
export type GameStatusPayload = any;
export type GrpcStatusPayload = any;
export type WebSocketStatusPayload = any;
export type DNSStatusPayload = any;
export interface CaptureDockerContainer {
  container_id: string;
  container_name: string;
  status: string;
  health?: { healthy: boolean; source: string } | null;
  running: boolean;
  base_image: string;
  exposed_ports?: Array<{ port: string; protocol: string }>;
  started_at?: number;
  stats?: { cpu_percent: number; memory_usage: number; memory_limit: number; memory_percent: number } | null;
}
export interface CaptureDockerStatusPayload {
  data: CaptureDockerContainer[] | null;
  errors: Array<{ metric: string[]; err: string }> | null;
}
export type CheckContext = { proxyUrl?: string; dockerTlsKey?: string };
