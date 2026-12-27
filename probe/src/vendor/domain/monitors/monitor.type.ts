export type MonitorType = "http" | "ping" | "pagespeed" | "hardware" | "docker" | "port" | "game" | "grpc" | "websocket" | "dns" | "heartbeat" | "unknown";
export type HttpStatusCode = number;
export const DefaultPageSpeedStrategy = "desktop";
export interface Monitor {
  id: string;
  teamId: string;
  type: MonitorType;
  url: string;
  name?: string;
  method: "GET" | "HEAD";
  secret?: string;
  ignoreTlsErrors: boolean;
  customUpCodes: number[];
  useAdvancedMatching: boolean;
  jsonPath?: string;
  matchMethod?: "equal" | "include" | "regex" | "";
  expectedValue?: string;
  port?: number;
  gameId?: string;
  grpcServiceName?: string;
  strategy?: "desktop" | "mobile";
  dockerLogsEnabled: boolean;
  dockerTlsCa?: string;
  dockerTlsCert?: string;
  dockerTlsKey?: string;
  dnsServer?: string;
  dnsRecordType?: string;
  [key: string]: any;
}
