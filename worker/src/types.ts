export const MONITOR_TYPES = ["http", "ping", "pagespeed", "hardware", "docker", "port", "game", "grpc", "websocket", "dns", "heartbeat", "unknown"] as const;
export const MONITOR_STATUSES = ["up", "down", "paused", "initializing", "maintenance", "breached"] as const;
export const GEO_CONTINENTS = ["NA", "SA", "EU", "AF", "AS", "OC"] as const;
export const NODE_MONITOR_TYPES: readonly string[] = ["game"];

function isHttpsCapture(url?: string) {
  if (!url) return false;
  try {
    const endpoint = new URL(url);
    return endpoint.protocol === "https:" && endpoint.pathname.replace(/\/+$/, "").endsWith("/metrics/docker");
  } catch {
    return false;
  }
}

export function requiresProtocolProbe(type: string, url?: string, dnsServer?: string): boolean {
  return NODE_MONITOR_TYPES.includes(type) || (type === "grpc" && !url?.startsWith("https://")) || (type === "docker" && !isHttpsCapture(url)) ||
    (type === "dns" && Boolean(dnsServer && !dnsServer.startsWith("https://")));
}
export type MonitorType = typeof MONITOR_TYPES[number];
export type MonitorStatus = typeof MONITOR_STATUSES[number];
export type MonitorExecutionLocation = "worker" | "node";

export type Monitor = {
  id: string;
  userId: string;
  teamId: string;
  name: string;
  description?: string;
  method: "GET" | "HEAD";
  status: MonitorStatus;
  statusWindow: boolean[];
  statusWindowSize: number;
  statusWindowThreshold: number;
  type: MonitorType;
  executionLocation: MonitorExecutionLocation;
  probeNodeId?: string | null;
  ignoreTlsErrors: boolean;
  proxyMode: "inherit" | "none" | "custom";
  proxyId?: string;
  useAdvancedMatching: boolean;
  jsonPath?: string;
  expectedValue?: string;
  matchMethod?: "equal" | "include" | "regex" | "";
  url: string;
  port?: number;
  isActive: boolean;
  interval: number;
  uptimePercentage?: number;
  notifications: string[];
  tags: string[];
  customUpCodes: number[];
  secret?: string;
  secretSet?: boolean;
  heartbeatSlug?: string;
  cpuAlertThreshold: number;
  cpuAlertCounter: number;
  memoryAlertThreshold: number;
  memoryAlertCounter: number;
  diskAlertThreshold: number;
  diskAlertCounter: number;
  tempAlertThreshold: number;
  tempAlertCounter: number;
  selectedDisks: string[];
  gameId?: string;
  grpcServiceName?: string;
  strategy?: "desktop" | "mobile";
  group: string | null;
  geoCheckEnabled: boolean;
  geoCheckLocations: string[];
  geoCheckInterval: number;
  dockerLogsEnabled: boolean;
  dockerAlertOnStopped: boolean;
  dockerAlertOnUnhealthy: boolean;
  dockerTlsCa?: string;
  dockerTlsCert?: string;
  dockerTlsKey?: string;
  dockerTlsKeySet: boolean;
  dnsServer?: string;
  dnsRecordType?: "A" | "AAAA" | "CNAME" | "MX" | "TXT" | "NS";
  recentChecks: Check[];
  createdAt: string;
  updatedAt: string;
  lastEvaluatedAt: number;
  nextCheckAt?: number;
  hardwareBreaches?: Record<string, boolean>;
  hardwareCounters?: Record<string, number>;
};

export type Check = {
  id: string;
  metadata: { monitorId: string; teamId: string; type: MonitorType };
  status: boolean;
  responseTime: number;
  timings?: Record<string, any>;
  statusCode: number;
  message: string;
  executionLocation?: MonitorExecutionLocation;
  cpu?: Record<string, any>;
  memory?: Record<string, any>;
  disk?: Record<string, any>[];
  host?: Record<string, any>;
  errors?: Record<string, any>[];
  capture?: Record<string, any>;
  containers?: Record<string, any>[];
  containerSummary?: Record<string, any>;
  net?: Record<string, any>[];
  accessibility?: number;
  bestPractices?: number;
  seo?: number;
  performance?: number;
  audits?: Record<string, any>;
  egressStatus?: "ok" | "degraded";
  createdAt: string;
  updatedAt: string;
};

export type Document = Record<string, any> & { id: string; teamId?: string; createdAt: string; updatedAt: string };
export type Row = Record<string, any>;

export const DEFAULT_SETTINGS = {
  id: "singleton",
  checkTTL: 30,
  language: "en",
  systemEmailSecure: false,
  systemEmailPool: false,
  systemEmailIgnoreTLS: false,
  systemEmailRequireTLS: false,
  systemEmailRejectUnauthorized: true,
  showURL: false,
  singleton: true,
  globalThresholds: {},
  globalProxyEnabled: false,
  globalProxyId: null,
  egressCheckEnabled: true,
  egressCheckTargets: ["https://www.cloudflare.com", "https://www.google.com"],
};
