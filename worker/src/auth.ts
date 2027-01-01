import type { Next } from "hono";
import type { AppContext, AuthUser, Env } from "./env";
import { Store } from "./db";
import { hashPassword, PASSWORD_PBKDF2_ITERATIONS, randomToken, sha256, signJwt, verifyJwt } from "./crypto";
import { body, fail, HttpError, id, nowIso, param } from "./utils";

export const publicUser = (user: Record<string, any>) => {
  const { password, passwordHash, profileImage, tokenVersion, ...safe } = user;
  return safe;
};

export async function issueToken(c: AppContext, user: Record<string, any>): Promise<string> {
  const ttl = Math.min(86_400, Math.max(300, Number(c.env.TOKEN_TTL_SECONDS || 43_200)));
  const sessionId = id(), expiresAt = Date.now() + ttl * 1000;
  const token = await signJwt({
    sub: user.id, sid: sessionId, teamId: user.teamId, email: user.email, role: user.role,
    tv: user.tokenVersion || 0, iat: Math.floor(Date.now() / 1000), exp: Math.floor(expiresAt / 1000), iss: "checkmate-cloudflare",
  }, c.env.JWT_SECRET);
  await c.env.DB.prepare("INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)")
    .bind(sessionId, user.id, await sha256(token), expiresAt, nowIso()).run();
  return token;
}

export async function jwtMiddleware(c: AppContext, next: Next) {
  const header = c.req.header("Authorization") || "";
  if (!header.startsWith("Bearer ")) return fail(c, "Authentication required", 401);
  const token = header.slice(7);
  const payload = await verifyJwt(token, c.env.JWT_SECRET);
  if (!payload || payload.iss !== "checkmate-cloudflare" || typeof payload.sub !== "string") return fail(c, "Invalid or expired token", 401);
  const row = await c.env.DB.prepare(`SELECT s.id AS session_id,s.revoked_at,s.expires_at,u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND u.id=?`)
    .bind(await sha256(token), payload.sub).first<Record<string, any>>();
  if (!row || row.revoked_at || Number(row.expires_at) <= Date.now() || Number(row.token_version) !== Number(payload.tv)) return fail(c, "Session is no longer valid", 401);
  const store = new Store(c.env), entity = store.userEntity(row, true);
  if (!entity.isActive) return fail(c, "Account is disabled", 403);
  c.set("user", { id: entity.id, teamId: entity.teamId, email: entity.email, role: entity.role, sessionId: row.session_id, tokenVersion: row.token_version } as AuthUser);
  await next();
}

export const roles = (...allowed: string[]) => async (c: AppContext, next: Next) => {
  const user = c.get("user");
  if (!user || !user.role.some(role => allowed.includes(role))) return fail(c, "Insufficient permissions", 403);
  await next();
};

export async function rateLimit(c: AppContext, bucket: string, limit: number, windowMs: number, subject?: string): Promise<boolean> {
  const identity = subject || c.req.header("CF-Connecting-IP") || "local";
  const key = await sha256(`${c.env.JWT_SECRET}:rate:${identity}`);
  const now = Date.now(), windowStart = Math.floor(now / windowMs) * windowMs;
  const row = await c.env.DB.prepare(`INSERT INTO rate_limits(bucket,subject,window_start,count,expires_at) VALUES(?,?,?,?,?) ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=count+1 RETURNING count`)
    .bind(bucket, key, windowStart, 1, windowStart + windowMs + 60_000).first<Record<string, any>>();
  const count = Number(row?.count || 1);
  c.header("RateLimit-Limit", String(limit));
  c.header("RateLimit-Remaining", String(Math.max(0, limit - count)));
  if (count > limit) {
    c.header("Retry-After", String(Math.ceil((windowStart + windowMs - now) / 1000)));
    return false;
  }
  return true;
}

const validEmail = (email: unknown): email is string => typeof email === "string" && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const validPassword = (password: unknown): password is string => typeof password === "string" && password.length >= 8 && password.length <= 256 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password);

export function registerAuthRoutes(app: any) {
  app.post("/api/v1/auth/register", async (c: AppContext) => {
    if (!await rateLimit(c, "register", 5, 60 * 60_000)) return fail(c, "Too many registration attempts", 429);
    const input = await body(c, 2_097_152), data = input.user || {};
    if (!validEmail(data.email) || !validPassword(data.password)) return fail(c, "A valid email and a password with upper/lowercase letters and a number are required");
    const store = new Store(c.env);
    if (await store.userByEmail(data.email)) return fail(c, "An account with this email already exists", 409);
    const superadminExists = await store.superadminExists();
    const passwordHash = await hashPassword(data.password);
    let user: Record<string, any> | null;
    const details = { firstName: String(data.firstName || "").trim().slice(0, 100), lastName: String(data.lastName || "").trim().slice(0, 100), email: data.email.toLowerCase(), isActive: true, isVerified: true, checkTTL: 30 };
    if (!superadminExists) {
      user = await store.registerInitialAdmin({ ...details, role: ["superadmin"], teamId: id() }, passwordHash, `${details.firstName || "My"}'s Team`);
      if (!user) return fail(c, "Initial setup has already completed; use an invitation", 409);
    } else {
      if (!input.token) return fail(c, "An invitation is required", 403);
      const tokenHash = await sha256(input.token);
      const invites = await store.docs("invites", undefined, undefined, 1000);
      const invite = invites.find(item => item.tokenHash === tokenHash && !item.usedAt && Date.parse(item.expiresAt) > Date.now());
      if (!invite || invite.email.toLowerCase() !== data.email.toLowerCase()) return fail(c, "Invitation is invalid or expired", 403);
      user = await store.registerInvitedUser({ ...details, role: invite.role || ["user"], teamId: invite.teamId }, passwordHash, invite);
      if (!user) return fail(c, "Invitation has already been used or expired", 409);
    }
    const token = await issueToken(c, { ...user, tokenVersion: 0 });
    return c.json({ success: true, msg: "User registered successfully", data: { user: publicUser(user), token } }, 201);
  });

  app.post("/api/v1/auth/login", async (c: AppContext) => {
    if (!await rateLimit(c, "login", 10, 15 * 60_000)) return fail(c, "Too many login attempts", 429);
    const input = await body(c);
    if (!validEmail(input.email) || typeof input.password !== "string") return fail(c, "Invalid credentials", 401);
    const store = new Store(c.env), row = await store.userByEmail(input.email);
    const { verifyPassword } = await import("./crypto");
    const valid = row ? await verifyPassword(input.password, row.password_hash) : await verifyPassword(input.password, `pbkdf2-sha256$${PASSWORD_PBKDF2_ITERATIONS}$AAECAwQFBgcICQoLDA0ODw==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`);
    if (!row || !valid) return fail(c, "Invalid credentials", 401);
    const user = store.userEntity(row, true);
    if (!user.isActive) return fail(c, "Account is disabled", 403);
    const token = await issueToken(c, user);
    return c.json({ success: true, msg: "User logged in successfully", data: { user: publicUser(user), token } });
  });

  app.get("/api/v1/auth/users/superadmin", async (c: AppContext) => c.json({ success: true, msg: "Superadmin existence checked successfully", data: await new Store(c.env).superadminExists() }));

  app.post("/api/v1/auth/recovery/request", async (c: AppContext) => {
    if (!await rateLimit(c, "recovery", 5, 60 * 60_000)) return fail(c, "Too many recovery attempts", 429);
    const input = await body(c), store = new Store(c.env);
    if (validEmail(input.email)) {
      const row = await store.userByEmail(input.email);
      if (row) {
        const user = store.userEntity(row), token = randomToken();
        const recovery = await store.putDoc("recovery", { tokenHash: await sha256(token), userId: user.id, email: user.email, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), usedAt: null }, user.teamId);
        try {
          const { sendRecoveryEmail } = await import("./notifications");
          await sendRecoveryEmail(c.env, store, user, token, new URL(c.req.url).origin);
        } catch {
          console.warn(JSON.stringify({ event: "password_recovery_delivery_failed", requestId: c.get("requestId") }));
          try { await store.deleteDoc("recovery", recovery.id, user.teamId); }
          catch { console.warn(JSON.stringify({ event: "password_recovery_cleanup_failed", requestId: c.get("requestId") })); }
        }
      }
    }
    return c.json({ success: true, msg: "If the account exists, a password recovery email has been sent" });
  });
  app.post("/api/v1/auth/recovery/validate", async (c: AppContext) => {
    const input = await body(c), tokenHash = await sha256(String(input.recoveryToken || ""));
    const recovery = (await new Store(c.env).docs("recovery", undefined, undefined, 1000)).find(item => item.tokenHash === tokenHash && !item.usedAt && Date.parse(item.expiresAt) > Date.now());
    if (!recovery) return fail(c, "Recovery token is invalid or expired", 400);
    return c.json({ success: true, msg: "Recovery token is valid" });
  });
  app.post("/api/v1/auth/recovery/reset", async (c: AppContext) => {
    const input = await body(c);
    if (!validPassword(input.password)) return fail(c, "Password does not meet complexity requirements");
    const store = new Store(c.env), tokenHash = await sha256(String(input.recoveryToken || ""));
    const recovery = (await store.docs("recovery", undefined, undefined, 1000)).find(item => item.tokenHash === tokenHash && !item.usedAt && Date.parse(item.expiresAt) > Date.now());
    if (!recovery) return fail(c, "Recovery token is invalid or expired", 400);
    const row = await store.userById(recovery.userId, recovery.teamId);
    if (!row) return fail(c, "Recovery token is invalid or expired", 400);
    const timestamp = nowIso(), passwordHash = await hashPassword(input.password);
    const conditions = "collection='recovery' AND id=? AND team_id=? AND json_extract(data,'$.usedAt') IS NULL AND json_extract(data,'$.expiresAt')>?";
    const results = await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE users SET password_hash=?,token_version=token_version+1,data=json_set(data,'$.updatedAt',?),updated_at=? WHERE id=? AND team_id=? AND EXISTS(SELECT 1 FROM documents WHERE ${conditions})`).bind(passwordHash, timestamp, timestamp, recovery.userId, recovery.teamId, recovery.id, recovery.teamId, timestamp),
      c.env.DB.prepare(`UPDATE documents SET data=json_set(data,'$.usedAt',?),updated_at=? WHERE ${conditions} AND EXISTS(SELECT 1 FROM users WHERE id=? AND token_version=?)`).bind(timestamp, timestamp, recovery.id, recovery.teamId, timestamp, recovery.userId, Number(row.token_version) + 1),
    ]);
    if (Number(results[0]?.meta.changes || 0) !== 1 || Number(results[1]?.meta.changes || 0) !== 1) return fail(c, "Recovery token has already been used or expired", 400);
    await c.env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(recovery.userId).run();
    const updatedRow = await store.userById(recovery.userId, recovery.teamId);
    if (!updatedRow) return fail(c, "Recovery token is invalid or expired", 400);
    const user = store.userEntity(updatedRow), token = await issueToken(c, { ...user, tokenVersion: Number(row.token_version) + 1 });
    return c.json({ success: true, msg: "Password has been reset successfully", data: { user, token } });
  });

  const secured = (path: string, handler: any, ...middleware: any[]) => app.register?.(path, handler, middleware);
  app.get("/api/v1/auth/users", jwtMiddleware, roles("admin", "superadmin"), async (c: AppContext) => c.json({ success: true, msg: "Users retrieved successfully", data: await new Store(c.env).users(c.get("user")!.teamId) }));
  app.post("/api/v1/auth/users", jwtMiddleware, roles("superadmin"), async (c: AppContext) => {
    const actor = c.get("user")!, input = await body(c);
    if (!validEmail(input.email) || !validPassword(input.password)) return fail(c, "Valid email and password are required");
    const store = new Store(c.env);
    if (await store.userByEmail(input.email)) return fail(c, "Email already exists", 409);
    const role = Array.isArray(input.role) ? input.role.filter((r: string) => ["admin", "user"].includes(r)) : ["user"];
    const user = await store.createUser({ firstName: String(input.firstName || "").slice(0, 100), lastName: String(input.lastName || "").slice(0, 100), email: input.email.toLowerCase(), role: role.length ? role : ["user"], isActive: true, isVerified: true, teamId: actor.teamId, checkTTL: 30 }, await hashPassword(input.password));
    return c.json({ success: true, msg: "User created successfully", data: user }, 201);
  });
  app.get("/api/v1/auth/users/:userId", jwtMiddleware, roles("admin", "superadmin"), async (c: AppContext) => {
    const actor = c.get("user")!, row = await new Store(c.env).userById(param(c, "userId"), actor.teamId);
    if (!row) return fail(c, "User not found", 404);
    return c.json({ success: true, msg: "ok", data: new Store(c.env).userEntity(row) });
  });
  app.patch("/api/v1/auth/users/:userId", jwtMiddleware, roles("superadmin"), async (c: AppContext) => {
    const actor = c.get("user")!, input = await body(c), updates: Record<string, any> = {};
    for (const key of ["firstName", "lastName", "isActive", "isVerified"]) if (input[key] !== undefined) updates[key] = input[key];
    if (input.role && actor.id !== param(c, "userId")) updates.role = input.role.filter((r: string) => ["admin", "user"].includes(r));
    const user = await new Store(c.env).updateUser(param(c, "userId"), actor.teamId, updates, undefined, updates.isActive === false);
    if (!user) return fail(c, "User not found", 404);
    return c.json({ success: true, msg: "ok", data: user });
  });
  app.patch("/api/v1/auth/users/:userId/password", jwtMiddleware, roles("superadmin"), async (c: AppContext) => {
    const actor = c.get("user")!, input = await body(c);
    if (!validPassword(input.password)) return fail(c, "Password does not meet complexity requirements");
    const user = await new Store(c.env).updateUser(param(c, "userId"), actor.teamId, {}, await hashPassword(input.password), true);
    if (!user) return fail(c, "User not found", 404);
    await c.env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(param(c, "userId")).run();
    return c.json({ success: true, msg: "Password reset successfully" });
  });
  app.delete("/api/v1/auth/users/:userId", jwtMiddleware, roles("admin", "superadmin"), async (c: AppContext) => {
    const actor = c.get("user")!, targetId = param(c, "userId");
    if (actor.id === targetId) return fail(c, "Use account deletion to remove your own account", 400);
    const target = await new Store(c.env).userById(targetId, actor.teamId);
    if (!target) return fail(c, "User not found", 404);
    if (target.data.includes("superadmin") && !actor.role.includes("superadmin")) return fail(c, "Insufficient permissions", 403);
    await new Store(c.env).deleteUser(targetId, actor.teamId);
    return c.json({ success: true, msg: "User removed successfully" });
  });
  app.patch("/api/v1/auth/user", jwtMiddleware, async (c: AppContext) => {
    const actor = c.get("user")!, input = await body(c, 2_097_152), updates: Record<string, any> = {}, store = new Store(c.env);
    for (const key of ["firstName", "lastName"]) if (input[key] !== undefined) updates[key] = String(input[key]).trim().slice(0, 100);
    if (input.deleteProfileImage === "true" || input.deleteProfileImage === true) updates.avatarImage = null;
    if (input.profileImage instanceof File) {
      if (!["image/png", "image/jpeg"].includes(input.profileImage.type) || input.profileImage.size > 1_048_576) return fail(c, "Profile image must be a PNG or JPEG no larger than 1 MiB");
      const bytes = new Uint8Array(await input.profileImage.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      updates.avatarImage = btoa(binary);
    }
    if (input.email !== undefined) {
      if (!validEmail(input.email)) return fail(c, "Invalid email");
      const existing = await store.userByEmail(input.email);
      if (existing && existing.id !== actor.id) return fail(c, "Email already exists", 409);
      updates.email = input.email.toLowerCase();
    }
    if (input.password !== undefined || input.newPassword !== undefined) {
      if (typeof input.password !== "string" || !validPassword(input.newPassword)) return fail(c, "Current password and a valid new password are required");
      const row = await store.userById(actor.id, actor.teamId);
      const { verifyPassword } = await import("./crypto");
      if (!row || !await verifyPassword(input.password, row.password_hash)) return fail(c, "Current password is incorrect", 403);
      const user = await store.updateUser(actor.id, actor.teamId, updates, await hashPassword(input.newPassword));
      await c.env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND id<>?").bind(actor.id, actor.sessionId).run();
      return c.json({ success: true, msg: "User updated successfully", data: user });
    }
    const user = await store.updateUser(actor.id, actor.teamId, updates);
    return c.json({ success: true, msg: "User updated successfully", data: user });
  });
  app.delete("/api/v1/auth/user", jwtMiddleware, async (c: AppContext) => {
    const actor = c.get("user")!;
    if (actor.role.includes("superadmin")) return fail(c, "Transfer the superadmin role before deleting this account", 400);
    await new Store(c.env).deleteUser(actor.id, actor.teamId);
    return c.json({ success: true, msg: "User deleted successfully" });
  });
}
