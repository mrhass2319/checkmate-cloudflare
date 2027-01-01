import { roles } from "./auth";
import { Store } from "./db";
import { sendSystemEmail } from "./email";
import { safeHttpUrl, sampleEmail, TEMPLATE_DEFAULTS, TEMPLATE_FIELDS, TEMPLATE_KEYS, TEMPLATE_LIMITS, type TemplateCopy, type TemplateKey, type TemplateOverrides } from "./email-templates";
import type { AppContext, Env } from "./env";
import { body, fail, HttpError, ok, param } from "./utils";

const admin = roles("admin", "superadmin");
const COLLECTION = "email_templates", DOC_ID = "singleton", MAX_LOGO_BYTES = 1_048_576;
type StoredTemplate = Partial<TemplateCopy> & { logoKey?: string; logoContentType?: string; logoVersion?: string };
type StoredTemplates = Partial<Record<TemplateKey, StoredTemplate>>;

const isKey = (value: string): value is TemplateKey => (TEMPLATE_KEYS as readonly string[]).includes(value);
const appBase = (env: Env["Bindings"], origin?: string) => (safeHttpUrl(env.CLIENT_HOST) ?? safeHttpUrl(origin))?.replace(/\/$/, "") ?? null;
const logoUrl = (base: string | null, key: TemplateKey, stored?: StoredTemplate) =>
  base && stored?.logoKey ? `${base}/api/v1/email-templates/${key}/logo?v=${encodeURIComponent(stored.logoVersion ?? "1")}` : null;

async function storedTemplates(store: Store): Promise<StoredTemplates> {
  const doc = await store.getDoc(COLLECTION, DOC_ID, undefined, true);
  return (doc?.templates ?? {}) as StoredTemplates;
}
async function saveTemplates(store: Store, templates: StoredTemplates) {
  await store.putDoc(COLLECTION, { id: DOC_ID, templates });
}

function toOverrides(templates: StoredTemplates, base: string | null): TemplateOverrides {
  const result: TemplateOverrides = {};
  for (const key of TEMPLATE_KEYS) {
    const stored = templates[key];
    if (!stored) continue;
    result[key] = { subject: stored.subject, heading: stored.heading, text: stored.text, footer: stored.footer, logoUrl: logoUrl(base, key, stored) };
  }
  return result;
}

// Saved admin customisations for every template, with absolute logo URLs for email clients.
export async function templateOverrides(store: Store, origin?: string): Promise<TemplateOverrides> {
  try { return toOverrides(await storedTemplates(store), appBase(store.env, origin)); }
  catch { return {}; }
}

function parseCopy(input: Record<string, unknown>): Partial<TemplateCopy> {
  const result: Partial<TemplateCopy> = {};
  for (const field of TEMPLATE_FIELDS) {
    const value = input[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") throw new HttpError(400, `Template ${field} must be text`);
    if (value.length > TEMPLATE_LIMITS[field]) throw new HttpError(400, `Template ${field} must be at most ${TEMPLATE_LIMITS[field]} characters`);
    if (value.trim()) result[field] = value.replace(/\r\n/g, "\n");
  }
  return result;
}

function templateKey(c: AppContext): TemplateKey {
  const key = param(c, "key");
  if (!isKey(key)) throw new HttpError(404, "Email template not found");
  return key;
}

async function previewFor(c: AppContext, key: TemplateKey, input: Record<string, unknown>) {
  const store = new Store(c.env), base = appBase(c.env, new URL(c.req.url).origin) ?? new URL(c.req.url).origin;
  const overrides = toOverrides(await storedTemplates(store), base);
  parseCopy(input);
  // Fields present in the request (even blank, meaning "default") replace the saved copy for this render only.
  const draft = { ...overrides[key] };
  for (const field of TEMPLATE_FIELDS) if (typeof input[field] === "string") draft[field] = input[field] as string;
  overrides[key] = draft;
  return sampleEmail(key, base, overrides);
}

function detectImage(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.slice(0, 6)))) return "image/gif";
  return null;
}

export function registerEmailTemplateRoutes(app: any) {
  app.get("/api/v1/settings/email-templates", admin, async (c: AppContext) => {
    const templates = await storedTemplates(new Store(c.env)), base = appBase(c.env, new URL(c.req.url).origin);
    return ok(c, "Email templates fetched successfully", {
      templates: TEMPLATE_KEYS.map(key => {
        const { placeholders, ...defaults } = TEMPLATE_DEFAULTS[key], stored = templates[key] ?? {};
        return {
          key, placeholders, defaults,
          custom: Object.fromEntries(TEMPLATE_FIELDS.map(field => [field, stored[field] ?? ""])),
          logoUrl: logoUrl(base, key, stored),
        };
      }),
    });
  });

  app.put("/api/v1/settings/email-templates/:key", admin, async (c: AppContext) => {
    const key = templateKey(c), store = new Store(c.env), templates = await storedTemplates(store), current = templates[key] ?? {};
    const { logoKey, logoContentType, logoVersion } = current;
    templates[key] = { ...parseCopy(await body(c, 32_768)), ...(logoKey ? { logoKey, logoContentType, logoVersion } : {}) };
    await saveTemplates(store, templates);
    return ok(c, "Email template saved");
  });

  app.delete("/api/v1/settings/email-templates/:key", admin, async (c: AppContext) => {
    const key = templateKey(c), store = new Store(c.env), templates = await storedTemplates(store);
    if (templates[key]?.logoKey) await c.env.FILES.delete(templates[key]!.logoKey!);
    delete templates[key];
    await saveTemplates(store, templates);
    return ok(c, "Email template reset to default");
  });

  app.post("/api/v1/settings/email-templates/:key/preview", admin, async (c: AppContext) => {
    const email = await previewFor(c, templateKey(c), await body(c, 32_768));
    return ok(c, "Email template preview rendered", email);
  });

  app.post("/api/v1/settings/email-templates/:key/test", admin, async (c: AppContext) => {
    const key = templateKey(c), input = await body(c, 32_768), to = String(input.to ?? "").trim();
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to) || to.length > 254) return fail(c, "Enter a valid recipient email address");
    const email = await previewFor(c, key, input);
    const result = await sendSystemEmail(new Store(c.env), to, `[Test] ${email.subject}`, email.html, undefined, { text: email.text });
    return ok(c, "Test email sent successfully", { messageId: result.messageId ?? null });
  });

  app.put("/api/v1/settings/email-templates/:key/logo", admin, async (c: AppContext) => {
    const key = templateKey(c), input = await body<Record<string, unknown>>(c, MAX_LOGO_BYTES + 65_536), file = input.logo;
    if (!(file instanceof File)) return fail(c, "Choose a logo image to upload");
    if (file.size > MAX_LOGO_BYTES) return fail(c, "Logo must be no larger than 1 MiB");
    const bytes = new Uint8Array(await file.arrayBuffer()), contentType = detectImage(bytes);
    if (!contentType) return fail(c, "Logo must be a PNG, JPEG or GIF image");
    const store = new Store(c.env), templates = await storedTemplates(store), logoKey = `email-templates/${key}/logo`;
    await c.env.FILES.put(logoKey, bytes, { httpMetadata: { contentType } });
    templates[key] = { ...templates[key], logoKey, logoContentType: contentType, logoVersion: Date.now().toString(36) };
    await saveTemplates(store, templates);
    return ok(c, "Email template logo uploaded", { logoUrl: logoUrl(appBase(c.env, new URL(c.req.url).origin), key, templates[key]) });
  });

  app.delete("/api/v1/settings/email-templates/:key/logo", admin, async (c: AppContext) => {
    const key = templateKey(c), store = new Store(c.env), templates = await storedTemplates(store), current = templates[key];
    if (current?.logoKey) {
      await c.env.FILES.delete(current.logoKey);
      const { logoKey: _key, logoContentType: _type, logoVersion: _version, ...rest } = current;
      templates[key] = rest;
      await saveTemplates(store, templates);
    }
    return ok(c, "Email template logo removed");
  });

  // Public so that email clients can load the image; only admin-uploaded, signature-checked images are served.
  app.get("/api/v1/email-templates/:key/logo", async (c: AppContext) => {
    const key = param(c, "key");
    const stored = isKey(key) ? (await storedTemplates(new Store(c.env)))[key] : undefined;
    const object = stored?.logoKey ? await c.env.FILES.get(stored.logoKey) : null;
    if (!object) return fail(c, "Logo not found", 404);
    return new Response(object.body, { headers: {
      "Content-Type": /^image\/(png|jpeg|gif)$/.test(stored!.logoContentType ?? "") ? stored!.logoContentType! : "application/octet-stream",
      "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "cross-origin",
    } });
  });
}
