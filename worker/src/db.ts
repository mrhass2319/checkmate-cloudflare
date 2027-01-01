import type { Env } from "./env";
import { DEFAULT_SETTINGS, requiresProtocolProbe, type Check, type Document, type Monitor, type Row } from "./types";
import { id, nowIso, parseJson, stripSecretFields } from "./utils";

const monitorFromRow = (row: Row): Monitor => {
  const parsed = parseJson<Monitor>(row.data, {} as Monitor);
  return { ...parsed, executionLocation: parsed.executionLocation || (requiresProtocolProbe(row.type, parsed.url, parsed.dnsServer) || row.type === "ping" ? "node" : "worker"), id: row.id, teamId: row.team_id, userId: row.user_id, type: row.type, status: row.status, isActive: Boolean(row.is_active), nextCheckAt: row.next_check_at, lastEvaluatedAt: row.last_evaluated_at, createdAt: row.created_at, updatedAt: row.updated_at };
};
const checkFromRow = (row: Row): Check => parseJson<Check>(row.data, {} as Check);
const docFromRow = (row: Row): Document => ({ ...parseJson<Document>(row.data, {} as Document), id: row.id, ...(row.team_id ? { teamId: row.team_id } : {}), createdAt: row.created_at, updatedAt: row.updated_at });

export class Store {
  constructor(public env: Env["Bindings"]) {}

  async createTeam(name: string): Promise<Row> {
    const team = { id: id(), name, created_at: nowIso(), updated_at: nowIso() };
    await this.env.DB.prepare("INSERT INTO teams(id,name,created_at,updated_at) VALUES(?,?,?,?)").bind(team.id, team.name, team.created_at, team.updated_at).run();
    return team;
  }
  async team(teamId: string) { return this.env.DB.prepare("SELECT * FROM teams WHERE id=?").bind(teamId).first<Row>(); }

  private newUser(data: Record<string, any>): Document {
    const timestamp = nowIso(), user: Record<string, any> = { ...data, id: data.id || id(), createdAt: timestamp, updatedAt: timestamp };
    delete user.password;
    delete user.passwordHash;
    return user as Document;
  }
  private insertUser(user: Document, passwordHash: string) {
    return this.env.DB.prepare("INSERT INTO users(id,team_id,email,password_hash,data,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
      .bind(user.id, user.teamId, user.email.toLowerCase(), passwordHash, JSON.stringify(user), user.createdAt, user.updatedAt);
  }
  async createUser(data: Record<string, any>, passwordHash: string): Promise<Document> {
    const user = this.newUser(data);
    await this.insertUser(user, passwordHash).run();
    return user;
  }
  async registerInitialAdmin(data: Record<string, any>, passwordHash: string, teamName: string): Promise<Document | null> {
    const user = this.newUser(data), teamId = user.teamId, marker = id();
    const results = await this.env.DB.batch([
      this.env.DB.prepare("INSERT INTO metadata(key,value,updated_at) SELECT 'initial-admin',?,? WHERE NOT EXISTS(SELECT 1 FROM metadata WHERE key='initial-admin') AND NOT EXISTS(SELECT 1 FROM users WHERE EXISTS(SELECT 1 FROM json_each(json_extract(users.data,'$.role')) WHERE json_each.value='superadmin'))").bind(marker, user.createdAt),
      this.env.DB.prepare("INSERT INTO teams(id,name,created_at,updated_at) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM metadata WHERE key='initial-admin' AND value=?)").bind(teamId, teamName, user.createdAt, user.updatedAt, marker),
      this.env.DB.prepare("INSERT INTO users(id,team_id,email,password_hash,data,created_at,updated_at) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM metadata WHERE key='initial-admin' AND value=?)").bind(user.id, teamId, user.email.toLowerCase(), passwordHash, JSON.stringify(user), user.createdAt, user.updatedAt, marker),
    ]);
    return Number(results[2]?.meta.changes || 0) === 1 ? user : null;
  }
  async registerInvitedUser(data: Record<string, any>, passwordHash: string, invite: Document): Promise<Document | null> {
    const user = this.newUser(data), timestamp = nowIso();
    const conditions = "collection='invites' AND id=? AND team_id=? AND json_extract(data,'$.usedAt') IS NULL AND json_extract(data,'$.expiresAt')>?";
    const results = await this.env.DB.batch([
      this.env.DB.prepare(`INSERT INTO users(id,team_id,email,password_hash,data,created_at,updated_at) SELECT ?,?,?,?,?,?,? FROM documents WHERE ${conditions}`).bind(user.id, user.teamId, user.email.toLowerCase(), passwordHash, JSON.stringify(user), user.createdAt, user.updatedAt, invite.id, invite.teamId, timestamp),
      this.env.DB.prepare(`UPDATE documents SET data=json_set(data,'$.usedAt',?),updated_at=? WHERE ${conditions} AND EXISTS(SELECT 1 FROM users WHERE id=?)`).bind(timestamp, timestamp, invite.id, invite.teamId, timestamp, user.id),
    ]);
    return Number(results[0]?.meta.changes || 0) === 1 && Number(results[1]?.meta.changes || 0) === 1 ? user : null;
  }
  async userByEmail(email: string) { return this.env.DB.prepare("SELECT * FROM users WHERE email=? COLLATE NOCASE").bind(email.toLowerCase()).first<Row>(); }
  async userById(userId: string, teamId?: string) {
    const query = teamId ? "SELECT * FROM users WHERE id=? AND team_id=?" : "SELECT * FROM users WHERE id=?";
    const stmt = this.env.DB.prepare(query);
    return (teamId ? stmt.bind(userId, teamId) : stmt.bind(userId)).first<Row>();
  }
  userEntity(row: Row, includeSecrets = false): Document {
    const data = parseJson<Document>(row.data, {} as Document);
    const result = { ...data, id: row.id, teamId: row.team_id, email: row.email, createdAt: row.created_at, updatedAt: row.updated_at } as Document;
    return (includeSecrets ? { ...result, passwordHash: row.password_hash, tokenVersion: row.token_version } : stripSecretFields(result)) as Document;
  }
  async users(teamId: string) {
    const result = await this.env.DB.prepare("SELECT * FROM users WHERE team_id=? ORDER BY created_at ASC").bind(teamId).all<Row>();
    return result.results.map(row => this.userEntity(row));
  }
  async updateUser(userId: string, teamId: string, updates: Record<string, any>, passwordHash?: string, bumpTokenVersion = false) {
    const row = await this.userById(userId, teamId);
    if (!row) return null;
    const current = this.userEntity(row, true), timestamp = nowIso();
    const next: Record<string, any> = { ...current, ...updates, id: userId, teamId, email: (updates.email || current.email).toLowerCase(), updatedAt: timestamp };
    delete next.password;
    delete next.passwordHash;
    await this.env.DB.prepare(`UPDATE users SET email=?,data=?,updated_at=?,password_hash=?,token_version=token_version+? WHERE id=? AND team_id=?`)
      .bind(next.email, JSON.stringify(next), timestamp, passwordHash || row.password_hash, bumpTokenVersion ? 1 : 0, userId, teamId).run();
    return stripSecretFields(next);
  }
  async deleteUser(userId: string, teamId: string) { return this.env.DB.prepare("DELETE FROM users WHERE id=? AND team_id=?").bind(userId, teamId).run(); }
  async superadminExists() { return Boolean(await this.env.DB.prepare("SELECT 1 AS found FROM users WHERE json_extract(data,'$.role[0]')='superadmin' OR EXISTS(SELECT 1 FROM json_each(json_extract(users.data,'$.role')) WHERE json_each.value='superadmin') LIMIT 1").first()); }

  async createMonitor(input: Partial<Monitor>, teamId: string, userId: string): Promise<Monitor> {
    const timestamp = nowIso(), monitorId = input.id || id();
    const monitor: Monitor = {
      method: "GET", status: "initializing", statusWindow: [], statusWindowSize: 5, statusWindowThreshold: 60,
      executionLocation: "worker", ignoreTlsErrors: false, proxyMode: "inherit", useAdvancedMatching: false, isActive: true, interval: 60_000,
      notifications: [], tags: [], customUpCodes: [], cpuAlertThreshold: 100, cpuAlertCounter: 5,
      memoryAlertThreshold: 100, memoryAlertCounter: 5, diskAlertThreshold: 100, diskAlertCounter: 5,
      tempAlertThreshold: 100, tempAlertCounter: 5, selectedDisks: [], group: null, geoCheckEnabled: false,
      geoCheckLocations: [], geoCheckInterval: 300_000, dockerLogsEnabled: false, dockerAlertOnStopped: false,
      dockerAlertOnUnhealthy: false, dockerTlsKeySet: false, recentChecks: [], lastEvaluatedAt: 0,
      ...input, id: monitorId, teamId, userId, url: input.url || "", name: input.name || "Monitor", type: input.type || "http",
      createdAt: timestamp, updatedAt: timestamp,
    };
    monitor.executionLocation = requiresProtocolProbe(monitor.type, monitor.url, monitor.dnsServer) ? "node" : input.executionLocation || (monitor.type === "ping" ? "node" : "worker");
    if (monitor.type === "heartbeat") { monitor.url = ""; monitor.geoCheckEnabled = false; monitor.proxyMode = "none"; monitor.executionLocation = "worker"; }
    if (monitor.proxyMode !== "custom") delete monitor.proxyId;
    monitor.interval = Math.max(60_000, Number(monitor.interval) || 60_000);
    monitor.nextCheckAt = monitor.type === "heartbeat" ? Date.now() + monitor.interval : Date.now();
    await this.env.DB.prepare(`INSERT INTO monitors(id,team_id,user_id,type,status,is_active,heartbeat_slug,next_check_at,last_evaluated_at,data,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(monitor.id, teamId, userId, monitor.type, monitor.status, monitor.isActive ? 1 : 0, monitor.heartbeatSlug || null, monitor.nextCheckAt, monitor.lastEvaluatedAt, JSON.stringify(monitor), timestamp, timestamp).run();
    return this.publicMonitor(monitor);
  }
  async monitor(monitorId: string, teamId: string, internal = false) {
    const row = await this.env.DB.prepare("SELECT * FROM monitors WHERE id=? AND team_id=?").bind(monitorId, teamId).first<Row>();
    if (!row) return null;
    const monitor = monitorFromRow(row);
    return internal ? monitor : this.publicMonitor(monitor);
  }
  publicMonitor(monitor: Monitor): Monitor {
    const copy = { ...monitor, recentChecks: (monitor.recentChecks || []).map(check => ({ ...check })) };
    copy.secretSet = Boolean(copy.secret);
    delete copy.secret;
    delete copy.dockerTlsKey;
    delete copy.nextCheckAt;
    return copy;
  }
  async monitors(teamId: string): Promise<Monitor[]> {
    const result = await this.env.DB.prepare("SELECT * FROM monitors WHERE team_id=? ORDER BY created_at DESC").bind(teamId).all<Row>();
    return result.results.map(monitorFromRow);
  }
  async updateMonitor(monitorId: string, teamId: string, updates: Partial<Monitor>): Promise<Monitor | null> {
    const current = await this.monitor(monitorId, teamId, true);
    if (!current) return null;
    const next: Monitor = { ...current, ...updates, id: monitorId, teamId, type: current.type, updatedAt: nowIso() };
    if (next.proxyMode !== "custom") delete next.proxyId;
    next.interval = Math.max(60_000, Number(next.interval) || 60_000);
    next.nextCheckAt = updates.nextCheckAt !== undefined ? Number(updates.nextCheckAt) : updates.isActive === false ? Number.MAX_SAFE_INTEGER : updates.interval !== undefined && updates.interval !== current.interval ? Date.now() : current.nextCheckAt;
    if (!Number.isFinite(next.nextCheckAt) || Number(next.nextCheckAt) < 0) next.nextCheckAt = Date.now();
    await this.env.DB.prepare(`UPDATE monitors SET type=?,status=?,is_active=?,heartbeat_slug=?,next_check_at=?,last_evaluated_at=?,data=?,updated_at=? WHERE id=? AND team_id=?`)
      .bind(next.type, next.status, next.isActive ? 1 : 0, next.heartbeatSlug || null, next.nextCheckAt, next.lastEvaluatedAt, JSON.stringify(next), next.updatedAt, monitorId, teamId).run();
    return next;
  }
  async deleteMonitor(monitorId: string, teamId: string) {
    const monitor = await this.monitor(monitorId, teamId, true);
    if (!monitor) return null;
    const logRows = await this.env.DB.prepare("SELECT r2_key FROM docker_logs WHERE monitor_id=? AND team_id=?").bind(monitorId, teamId).all<Row>();
    const keys = logRows.results.map(row => String(row.r2_key));
    if (keys.length) await this.env.FILES.delete(keys);
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM checks WHERE monitor_id=? AND team_id=?").bind(monitorId, teamId),
      this.env.DB.prepare("DELETE FROM documents WHERE team_id=? AND ((collection='incidents' AND parent_id=?) OR (collection='geoChecks' AND parent_id=?))").bind(teamId, monitorId, monitorId),
      this.env.DB.prepare("DELETE FROM docker_logs WHERE monitor_id=? AND team_id=?").bind(monitorId, teamId),
      this.env.DB.prepare("UPDATE status_pages SET data=json_set(data,'$.monitors',json((SELECT json_group_array(value) FROM json_each(json_extract(status_pages.data,'$.monitors')) WHERE value<>?))),updated_at=? WHERE team_id=? AND EXISTS(SELECT 1 FROM json_each(json_extract(status_pages.data,'$.monitors')) WHERE value=?)").bind(monitorId, nowIso(), teamId, monitorId),
      this.env.DB.prepare("DELETE FROM monitors WHERE id=? AND team_id=?").bind(monitorId, teamId),
    ]);
    return monitor;
  }
  async dueMonitors(limit: number, now: number) {
    const result = await this.env.DB.prepare("SELECT * FROM monitors WHERE is_active=1 AND next_check_at<=? ORDER BY next_check_at ASC LIMIT ?").bind(now, limit).all<Row>();
    return result.results.map(monitorFromRow);
  }
  async claimMonitor(monitor: Monitor, leaseUntil: number): Promise<Monitor | null> {
    const row = await this.env.DB.prepare("UPDATE monitors SET next_check_at=? WHERE id=? AND team_id=? AND is_active=1 AND next_check_at=? RETURNING *")
      .bind(leaseUntil, monitor.id, monitor.teamId, monitor.nextCheckAt).first<Row>();
    return row ? monitorFromRow(row) : null;
  }

  async addCheck(check: Check) {
    await this.env.DB.prepare("INSERT INTO checks(id,monitor_id,team_id,status,response_time,created_ms,created_at,data) VALUES(?,?,?,?,?,?,?,?)")
      .bind(check.id, check.metadata.monitorId, check.metadata.teamId, check.status ? 1 : 0, check.responseTime, Date.parse(check.createdAt), check.createdAt, JSON.stringify(check)).run();
  }
  async checks(teamId: string, monitorId: string | undefined, start: number, limit: number, offset: number, order: "asc" | "desc", status?: string): Promise<{ checks: Check[]; count: number }> {
    const clauses = ["team_id=?", "created_ms>=?"], params: any[] = [teamId, start];
    if (monitorId) { clauses.push("monitor_id=?"); params.push(monitorId); }
    if (status === "up" || status === "down") { clauses.push("status=?"); params.push(status === "up" ? 1 : 0); }
    const where = clauses.join(" AND ");
    const countRow = await this.env.DB.prepare(`SELECT COUNT(*) AS count FROM checks WHERE ${where}`).bind(...params).first<Row>();
    const direction = order === "asc" ? "ASC" : "DESC";
    const result = await this.env.DB.prepare(`SELECT data FROM checks WHERE ${where} ORDER BY created_ms ${direction} LIMIT ? OFFSET ?`).bind(...params, limit, offset).all<Row>();
    return { checks: result.results.map(checkFromRow), count: Number(countRow?.count || 0) };
  }
  async allChecksInRange(teamId: string, monitorId: string | undefined, start: number, limit = 5000) {
    const query = monitorId ? "SELECT data FROM checks WHERE team_id=? AND monitor_id=? AND created_ms>=? ORDER BY created_ms ASC LIMIT ?" : "SELECT data FROM checks WHERE team_id=? AND created_ms>=? ORDER BY created_ms ASC LIMIT ?";
    const stmt = this.env.DB.prepare(query);
    const result = await (monitorId ? stmt.bind(teamId, monitorId, start, limit) : stmt.bind(teamId, start, limit)).all<Row>();
    return result.results.map(checkFromRow);
  }

  async putDoc(collection: string, value: Record<string, any>, teamId?: string, parentId?: string): Promise<Document> {
    const timestamp = nowIso(), docId = value.id || id();
    const existing = await this.getDoc(collection, docId, teamId, true);
    const doc = { ...existing, ...value, id: docId, ...(teamId ? { teamId } : {}), createdAt: existing?.createdAt || timestamp, updatedAt: timestamp } as Document;
    await this.env.DB.prepare(`INSERT INTO documents(collection,id,team_id,parent_id,data,created_ms,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET team_id=excluded.team_id,parent_id=excluded.parent_id,data=excluded.data,updated_at=excluded.updated_at`)
      .bind(collection, docId, teamId || null, parentId || value.monitorId || null, JSON.stringify(doc), Date.parse(doc.createdAt), doc.createdAt, doc.updatedAt).run();
    return doc;
  }
  async getDoc(collection: string, docId: string, teamId?: string, internal = false): Promise<Document | null> {
    const row = await this.env.DB.prepare("SELECT * FROM documents WHERE collection=? AND id=? AND (? IS NULL OR team_id=?)").bind(collection, docId, teamId || null, teamId || null).first<Row>();
    if (!row) return null;
    const doc = docFromRow(row);
    return internal ? doc : stripSecretFields(doc);
  }
  async docs(collection: string, teamId?: string, parentId?: string, limit = 1000): Promise<Document[]> {
    const result = await this.env.DB.prepare("SELECT * FROM documents WHERE collection=? AND (? IS NULL OR team_id=?) AND (? IS NULL OR parent_id=?) ORDER BY created_ms DESC LIMIT ?")
      .bind(collection, teamId || null, teamId || null, parentId || null, parentId || null, limit).all<Row>();
    return result.results.map(docFromRow);
  }
  async deleteDoc(collection: string, docId: string, teamId?: string) { return this.env.DB.prepare("DELETE FROM documents WHERE collection=? AND id=? AND (? IS NULL OR team_id=?)").bind(collection, docId, teamId || null, teamId || null).run(); }

  async settings(internal = false): Promise<Document> {
    let value = await this.getDoc("settings", "singleton", undefined, true);
    if (!value) value = await this.putDoc("settings", DEFAULT_SETTINGS);
    return internal ? value : stripSecretFields(value);
  }
  async log(level: string, message: string, context?: Record<string, any>) {
    return this.putDoc("logs", { level, message, context, timestamp: nowIso() });
  }
}
