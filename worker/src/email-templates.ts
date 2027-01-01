// Email-safe templates: table layout, inline styles, bulletproof buttons and a plain-text part.
// The <style> block only adds progressive enhancements (mobile padding, dark mode).

export type RenderedEmail = { subject: string; html: string; text: string };
type Tone = "critical" | "success" | "warning" | "info";
type Brand = { name: string; accent: string; logoUrl?: string | null; homeUrl?: string | null };
type Row = [label: string, value: string];
type Section = {
  preheader: string;
  brand: Brand;
  tone?: Tone;
  badge?: string;
  title: string;
  paragraphs: string[];
  rows?: Row[];
  bullets?: string[];
  cta?: { label: string; url: string };
  afterCta?: string[];
  footer: string[];
  footerLinks?: { label: string; url: string }[];
};

const palette = {
  brand: "#13715B", ink: "#101917", muted: "#55635C", subtle: "#7C8983", page: "#F6F8F7", card: "#FFFFFF", rule: "#DDE5E0",
};
const tones: Record<Tone, { fg: string; bg: string; border: string }> = {
  critical: { fg: "#A02B24", bg: "#FBECEA", border: "#EFC4BF" },
  success: { fg: "#0D6049", bg: "#ECF7F2", border: "#BFE3D3" },
  warning: { fg: "#8C5806", bg: "#FFF4E5", border: "#F3D7A8" },
  info: { fg: "#1F5FAE", bg: "#EAF2FC", border: "#C3D9F3" },
};
const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
const oneLine = (value: unknown, max = 200) => String(value ?? "").replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, max);

export function safeAccent(value: unknown): string {
  const raw = String(value ?? "").trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(raw);
  const hex = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : raw;
  return /^#[0-9a-f]{6}$/i.test(hex) ? hex.toUpperCase() : palette.brand;
}

function luminance(hex: string) {
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
// Choose the button label colour with the better WCAG contrast against the accent.
const onAccent = (accent: string) => (1.05 / (luminance(accent) + 0.05) >= (luminance(accent) + 0.05) / 0.05 ? "#FFFFFF" : palette.ink);

export function safeHttpUrl(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
}

function button(label: string, url: string, accent: string) {
  const href = escapeHtml(url), text = escapeHtml(label), color = onAccent(accent);
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 4px"><tr><td align="left">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${href}" style="height:44px;v-text-anchor:middle;width:240px" arcsize="18%" stroke="f" fillcolor="${accent}"><w:anchorlock/><center style="color:${color};font-family:Arial,sans-serif;font-size:15px;font-weight:bold">${text}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><a href="${href}" target="_blank" rel="noopener" class="cm-button" style="display:inline-block;background-color:${accent};color:${color};font-family:${font};font-size:15px;font-weight:600;line-height:20px;text-decoration:none;padding:12px 24px;border-radius:8px;mso-hide:all">${text}</a><!--<![endif]-->
</td></tr></table>`;
}

function render(section: Section): string {
  const accent = safeAccent(section.brand.accent), tone = section.tone ? tones[section.tone] : undefined;
  const brandName = escapeHtml(section.brand.name), logo = section.brand.logoUrl ? safeHttpUrl(section.brand.logoUrl) : null;
  const home = section.brand.homeUrl ? safeHttpUrl(section.brand.homeUrl) : null;
  const mark = logo
    ? `<img src="${escapeHtml(logo)}" alt="${brandName}" height="32" style="display:block;height:32px;max-width:200px;width:auto;border:0;outline:none;text-decoration:none">`
    : `<span class="cm-ink" style="font-family:${font};font-size:17px;font-weight:700;letter-spacing:-0.2px;color:${palette.ink}"><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background-color:${accent};margin-right:8px;vertical-align:middle"></span>${brandName}</span>`;
  const header = home ? `<a href="${escapeHtml(home)}" target="_blank" rel="noopener" style="text-decoration:none">${mark}</a>` : mark;
  const badge = section.badge && tone
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 16px;border-collapse:separate"><tr><td class="cm-badge" style="background-color:${tone.bg};border:1px solid ${tone.border};border-radius:999px;padding:4px 12px;font-family:${font};font-size:12px;font-weight:600;letter-spacing:0.3px;text-transform:uppercase;color:${tone.fg}"><span style="color:${tone.fg}">&#9679;</span>&nbsp;${escapeHtml(section.badge)}</td></tr></table>`
    : "";
  const paragraphs = section.paragraphs.map(paragraph => `<p class="cm-muted" style="margin:0 0 16px;font-family:${font};font-size:15px;line-height:24px;color:${palette.muted}">${paragraph}</p>`).join("");
  const rows = section.rows?.length
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="cm-panel" style="margin:4px 0 20px;background-color:${palette.page};border:1px solid ${palette.rule};border-radius:8px">${section.rows.map(([label, value], index) => `<tr><td style="padding:10px 16px;${index ? `border-top:1px solid ${palette.rule};` : ""}font-family:${font};font-size:13px;line-height:20px;color:${palette.subtle};width:34%;vertical-align:top" class="cm-subtle">${escapeHtml(label)}</td><td class="cm-ink" style="padding:10px 16px;${index ? `border-top:1px solid ${palette.rule};` : ""}font-family:${font};font-size:13px;line-height:20px;color:${palette.ink};font-weight:500;word-break:break-word">${escapeHtml(value)}</td></tr>`).join("")}</table>`
    : "";
  const bullets = section.bullets?.length
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px">${section.bullets.map(item => `<tr><td width="18" style="vertical-align:top;font-family:${font};font-size:15px;line-height:22px;color:${tone?.fg ?? accent}">&#8226;</td><td class="cm-ink" style="font-family:${font};font-size:14px;line-height:22px;color:${palette.ink}">${escapeHtml(item)}</td></tr>`).join("")}</table>`
    : "";
  const cta = section.cta ? button(section.cta.label, section.cta.url, accent) : "";
  const fallback = section.cta
    ? `<p class="cm-subtle" style="margin:12px 0 0;font-family:${font};font-size:12px;line-height:18px;color:${palette.subtle}">If the button does not work, copy this link into your browser:<br><a href="${escapeHtml(section.cta.url)}" style="color:${accent};word-break:break-all">${escapeHtml(section.cta.url)}</a></p>`
    : "";
  const after = (section.afterCta ?? []).map(item => `<p class="cm-subtle" style="margin:16px 0 0;font-family:${font};font-size:13px;line-height:20px;color:${palette.subtle}">${item}</p>`).join("");
  const links = (section.footerLinks ?? []).map(link => `<a href="${escapeHtml(link.url)}" target="_blank" rel="noopener" style="color:${palette.muted};text-decoration:underline">${escapeHtml(link.label)}</a>`).join(" &nbsp;&middot;&nbsp; ");
  const footer = [...section.footer.map(escapeHtml), ...(links ? [links] : [])].map(line => `<p style="margin:0 0 6px">${line}</p>`).join("");
  const strip = tone ? tone.fg : accent;
  return `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting"><meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(section.title)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
body{margin:0;padding:0;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
table{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}
img{-ms-interpolation-mode:bicubic}
a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}
@media only screen and (max-width:620px){.cm-container{width:100%!important}.cm-pad{padding-left:20px!important;padding-right:20px!important}.cm-title{font-size:22px!important;line-height:30px!important}}
@media (prefers-color-scheme:dark){.cm-bg{background-color:#0F1513!important}.cm-card{background-color:#161E1B!important;border-color:#2A3632!important}.cm-panel{background-color:#1C2622!important;border-color:#2A3632!important}.cm-ink{color:#ECEFED!important}.cm-muted{color:#A3ADA8!important}.cm-subtle{color:#8A9690!important}}
[data-ogsc] .cm-ink{color:#ECEFED!important}[data-ogsc] .cm-muted{color:#A3ADA8!important}
</style>
</head>
<body class="cm-bg" style="margin:0;padding:0;background-color:${palette.page}">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${palette.page}">${escapeHtml(section.preheader)}&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="cm-bg" bgcolor="${palette.page}" style="background-color:${palette.page}"><tr><td align="center" style="padding:32px 12px">
<!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="cm-container" style="max-width:600px;width:100%;border-collapse:separate">
<tr><td class="cm-pad" style="padding:0 8px 20px">${header}</td></tr>
<tr><td class="cm-card" bgcolor="${palette.card}" style="background-color:${palette.card};border:1px solid ${palette.rule};border-radius:12px;overflow:hidden">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:separate"><tr><td height="4" style="height:4px;line-height:4px;font-size:4px;background-color:${strip};border-radius:11px 11px 0 0">&nbsp;</td></tr>
<tr><td class="cm-pad" style="padding:32px 40px 36px">
${badge}<h1 class="cm-ink cm-title" style="margin:0 0 16px;font-family:${font};font-size:24px;line-height:32px;font-weight:700;letter-spacing:-0.3px;color:${palette.ink}">${escapeHtml(section.title)}</h1>
${paragraphs}${rows}${bullets}${cta}${fallback}${after}
</td></tr></table></td></tr>
<tr><td class="cm-pad cm-subtle" style="padding:20px 8px 0;font-family:${font};font-size:12px;line-height:18px;color:${palette.subtle}">${footer}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
}

function plain(section: Section): string {
  const strip = (value: string) => value.replace(/<br>/g, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  return [
    section.brand.name, "", ...(section.badge ? [`[${section.badge}]`] : []), section.title, "",
    ...section.paragraphs.map(strip).flatMap(item => [item, ""]),
    ...(section.rows ?? []).map(([label, value]) => `${label}: ${value}`), ...(section.rows?.length ? [""] : []),
    ...(section.bullets ?? []).map(item => `- ${item}`), ...(section.bullets?.length ? [""] : []),
    ...(section.cta ? [`${section.cta.label}: ${section.cta.url}`, ""] : []),
    ...(section.afterCta ?? []).map(strip).flatMap(item => [item, ""]),
    "--", ...section.footer, ...(section.footerLinks ?? []).map(link => `${link.label}: ${link.url}`),
  ].join("\n");
}

const build = (subject: string, section: Section): RenderedEmail => ({ subject: oneLine(subject, 380), html: render(section), text: plain(section) });
const checkmate = (appUrl?: string | null, logoUrl?: string | null): Brand => ({ name: "Checkmate", accent: palette.brand, homeUrl: appUrl, logoUrl });

export const TEMPLATE_KEYS = ["passwordReset", "invitation", "monitorDown", "monitorUp", "subscriptionConfirm", "subscriberDown", "subscriberUp", "subscriberMaintenance", "test"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];
export type TemplateCopy = { subject: string; heading: string; text: string; footer: string };
export const TEMPLATE_FIELDS = ["subject", "heading", "text", "footer"] as const;
export const TEMPLATE_LIMITS: Record<keyof TemplateCopy, number> = { subject: 200, heading: 200, text: 4000, footer: 1000 };
export type TemplateOverride = Partial<TemplateCopy> & { logoUrl?: string | null };
export type TemplateOverrides = Partial<Record<TemplateKey, TemplateOverride>>;

const subscriberFooterText = "You are receiving this because you subscribed to status updates for {{company}}.";
// Editable copy. Text supports blank-line paragraphs and **bold**; {{placeholders}} are filled per email.
export const TEMPLATE_DEFAULTS: Record<TemplateKey, TemplateCopy & { placeholders: string[] }> = {
  passwordReset: {
    placeholders: ["greeting", "firstName", "minutes"],
    subject: "Reset your Checkmate password", heading: "Reset your password",
    text: "{{greeting}} we received a request to reset the password for your Checkmate account.\n\nChoose a new password with the button below. For your security, this link expires in **{{minutes}} minutes** and can be used once.",
    footer: "You received this email because a password reset was requested for your Checkmate account.",
  },
  invitation: {
    placeholders: [],
    subject: "You have been invited to Checkmate", heading: "Join your team on Checkmate",
    text: "You have been invited to a Checkmate workspace for uptime, infrastructure and status-page monitoring. Create your account to get started.",
    footer: "You received this email because a Checkmate administrator invited this address.",
  },
  monitorDown: {
    placeholders: ["title", "summary", "monitor", "target", "type", "status"],
    subject: "[Checkmate] {{title}}", heading: "{{title}}",
    text: "Checkmate detected a problem with one of your monitors.\n\n{{summary}}",
    footer: "You are receiving this alert because this address is configured as a Checkmate email notification channel.",
  },
  monitorUp: {
    placeholders: ["title", "summary", "monitor", "target", "type", "status"],
    subject: "[Checkmate] {{title}}", heading: "{{title}}",
    text: "Good news: this monitor is healthy again.\n\n{{summary}}",
    footer: "You are receiving this alert because this address is configured as a Checkmate email notification channel.",
  },
  subscriptionConfirm: {
    placeholders: ["company"],
    subject: "Confirm your subscription to {{company}} status updates", heading: "Confirm your subscription",
    text: "Thanks for subscribing to status updates for **{{company}}**. Confirm your email address to receive outage, recovery and scheduled maintenance notices.",
    footer: "Sent on behalf of {{company}}.",
  },
  subscriberDown: {
    placeholders: ["company", "service", "time"],
    subject: "[{{company}}] {{service}} is experiencing an outage", heading: "{{service}} is experiencing an outage",
    text: "We detected that **{{service}}** is currently unavailable. We are investigating and will email you again when it recovers.",
    footer: subscriberFooterText,
  },
  subscriberUp: {
    placeholders: ["company", "service", "time"],
    subject: "[{{company}}] {{service}} has recovered", heading: "{{service}} is operational again",
    text: "**{{service}}** has recovered and is operating normally. Thank you for your patience.",
    footer: subscriberFooterText,
  },
  subscriberMaintenance: {
    placeholders: ["company", "name", "start", "end", "schedule"],
    subject: "[{{company}}] Scheduled maintenance: {{name}}", heading: "{{name}}",
    text: "We have scheduled maintenance that may briefly affect the services below. No action is needed on your part.",
    footer: subscriberFooterText,
  },
  test: {
    placeholders: [],
    subject: "This is a test email from Checkmate", heading: "Your email settings work",
    text: "Checkmate delivered this message using your configured email transport. Password resets, invitations, alerts and status-page subscriber updates will use the same settings.",
    footer: "Sent from Checkmate email settings.",
  },
};

const fill = (template: string, vars: Record<string, string>) =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => (Object.hasOwn(vars, name) ? vars[name]! : match));
const richText = (value: string) => escapeHtml(value).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\r?\n/g, "<br>");

function copy(key: TemplateKey, vars: Record<string, string>, overrides?: TemplateOverrides) {
  const custom = overrides?.[key] ?? {}, defaults = TEMPLATE_DEFAULTS[key];
  const pick = (field: keyof TemplateCopy) => fill(String(custom[field] ?? "").trim() ? String(custom[field]).slice(0, TEMPLATE_LIMITS[field]) : defaults[field], vars);
  return {
    subject: oneLine(pick("subject"), 380),
    heading: oneLine(pick("heading"), 300),
    paragraphs: pick("text").split(/\r?\n\s*\r?\n/).map(item => item.trim()).filter(Boolean).map(richText),
    footer: pick("footer").split(/\r?\n/).map(item => oneLine(item, 500)).filter(Boolean),
    logoUrl: custom.logoUrl || null,
  };
}

export function formatTime(value: string | number | Date, timeZone = "Etc/UTC") {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  try { return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" }).format(date); }
  catch { return date.toISOString(); }
}

export function passwordResetEmail(input: { firstName?: string; link: string; appUrl?: string; expiresMinutes?: number }, overrides?: TemplateOverrides): RenderedEmail {
  const minutes = input.expiresMinutes ?? 15, name = oneLine(input.firstName, 100);
  const c = copy("passwordReset", { greeting: name ? `Hi ${name},` : "Hi,", firstName: name, minutes: String(minutes) }, overrides);
  return build(c.subject, {
    preheader: `Use this link within ${minutes} minutes to choose a new password.`,
    brand: checkmate(input.appUrl, c.logoUrl), tone: "info", badge: "Password reset", title: c.heading, paragraphs: c.paragraphs,
    cta: { label: "Choose a new password", url: input.link },
    afterCta: ["If you did not request a password reset, you can safely ignore this email; your password will not change."],
    footer: c.footer,
  });
}

export type MonitorAlert = {
  type: string; severity: Tone;
  monitor: { id: string; name: string; url: string; type: string; status: string };
  content: { title: string; summary: string; details: string[]; timestamp: Date };
  clientHost?: string;
};
const alertBadges: Record<string, string> = { monitor_down: "Down", monitor_up: "Recovered", threshold_breach: "Threshold breached", threshold_resolved: "Thresholds recovered" };

export function monitorPath(monitor: { id: string; type: string }) {
  const section = monitor.type === "hardware" ? "infrastructure" : monitor.type === "pagespeed" ? "pagespeed" : "uptime";
  return `/${section}/${encodeURIComponent(monitor.id)}`;
}

export function monitorAlertEmail(alert: MonitorAlert, overrides?: TemplateOverrides): RenderedEmail {
  const base = safeHttpUrl(alert.clientHost)?.replace(/\/$/, "");
  const problem = alert.severity === "critical" || alert.severity === "warning";
  const rows: Row[] = [
    ["Monitor", oneLine(alert.monitor.name)],
    ...(alert.monitor.url ? [["Target", oneLine(alert.monitor.url, 500)] as Row] : []),
    ["Type", oneLine(alert.monitor.type, 50)],
    ["Status", oneLine(alert.monitor.status, 50)],
    ["Detected", formatTime(alert.content.timestamp)],
  ];
  const c = copy(problem ? "monitorDown" : "monitorUp", {
    title: oneLine(alert.content.title, 300), summary: oneLine(alert.content.summary, 1000), monitor: oneLine(alert.monitor.name),
    target: oneLine(alert.monitor.url, 500), type: oneLine(alert.monitor.type, 50), status: oneLine(alert.monitor.status, 50),
  }, overrides);
  return build(c.subject, {
    preheader: oneLine(alert.content.summary) || alert.content.title,
    brand: checkmate(base, c.logoUrl), tone: alert.severity, badge: alertBadges[alert.type] ?? "Alert", title: c.heading, paragraphs: c.paragraphs,
    rows, bullets: alert.content.details.map(item => oneLine(item, 300)),
    ...(base ? { cta: { label: "View monitor", url: `${base}${monitorPath(alert.monitor)}` } } : {}),
    footer: c.footer,
  });
}

export type PageBrand = { companyName: string; color?: string; logoUrl?: string | null; pageUrl: string; timezone?: string };
const pageBrand = (page: PageBrand, logoUrl: string | null): Brand => ({ name: oneLine(page.companyName, 200) || "Status", accent: safeAccent(page.color), logoUrl: logoUrl || page.logoUrl, homeUrl: page.pageUrl });
const subscriberLinks = (page: PageBrand, unsubscribeUrl: string) => [{ label: "View status page", url: page.pageUrl }, { label: "Unsubscribe", url: unsubscribeUrl }];

export function subscriptionConfirmEmail(page: PageBrand, confirmUrl: string, overrides?: TemplateOverrides): RenderedEmail {
  const company = oneLine(page.companyName, 200), c = copy("subscriptionConfirm", { company }, overrides);
  return build(c.subject, {
    preheader: `One click to start receiving ${company} incident and maintenance updates.`,
    brand: pageBrand(page, c.logoUrl), title: c.heading, paragraphs: c.paragraphs,
    cta: { label: "Confirm subscription", url: confirmUrl },
    afterCta: ["This link expires in 48 hours. If you did not request this, ignore this email and you will not be subscribed."],
    footer: c.footer, footerLinks: [{ label: "View status page", url: page.pageUrl }],
  });
}

export function subscriberStatusEmail(page: PageBrand, input: { monitorName: string; event: "down" | "up"; at: string | number; unsubscribeUrl: string }, overrides?: TemplateOverrides): RenderedEmail {
  const company = oneLine(page.companyName, 200), name = oneLine(input.monitorName), down = input.event === "down";
  const when = formatTime(input.at, page.timezone), c = copy(down ? "subscriberDown" : "subscriberUp", { company, service: name, time: when }, overrides);
  return build(c.subject, {
    preheader: down ? `${name} became unavailable at ${when}.` : `${name} is operational again as of ${when}.`,
    brand: pageBrand(page, c.logoUrl), tone: down ? "critical" : "success", badge: down ? "Outage" : "Resolved", title: c.heading, paragraphs: c.paragraphs,
    rows: [["Service", name], ["Status", down ? "Unavailable" : "Operational"], [down ? "Started" : "Recovered", when]],
    cta: { label: "View live status", url: page.pageUrl },
    footer: c.footer, footerLinks: subscriberLinks(page, input.unsubscribeUrl),
  });
}

export function subscriberMaintenanceEmail(page: PageBrand, input: { name: string; start: string; end: string; repeat?: number; durationUnit?: string; services: string[]; unsubscribeUrl: string }, overrides?: TemplateOverrides): RenderedEmail {
  const company = oneLine(page.companyName, 200), name = oneLine(input.name);
  const start = formatTime(input.start, page.timezone), end = formatTime(input.end, page.timezone);
  const count = Math.floor(Number(input.repeat)), unit = ["minutes", "hours", "days", "weeks"].includes(String(input.durationUnit)) ? String(input.durationUnit) : "";
  const repeat = count > 0 && unit ? (count === 1 ? `Repeats every ${unit.slice(0, -1)}` : `Repeats every ${count} ${unit}`) : "One-time";
  const c = copy("subscriberMaintenance", { company, name, start, end, schedule: repeat }, overrides);
  return build(c.subject, {
    preheader: `Planned maintenance from ${start} to ${end}.`,
    brand: pageBrand(page, c.logoUrl), tone: "warning", badge: "Scheduled maintenance", title: c.heading, paragraphs: c.paragraphs,
    rows: [["Starts", start], ["Ends", end], ["Schedule", repeat]],
    bullets: input.services.map(service => oneLine(service)),
    cta: { label: "View status page", url: page.pageUrl },
    footer: c.footer, footerLinks: subscriberLinks(page, input.unsubscribeUrl),
  });
}

export function invitationEmail(input: { link: string; appUrl?: string }, overrides?: TemplateOverrides): RenderedEmail {
  const c = copy("invitation", {}, overrides);
  return build(c.subject, {
    preheader: "Accept your invitation to join your team on Checkmate.",
    brand: checkmate(input.appUrl, c.logoUrl), tone: "info", badge: "Invitation", title: c.heading, paragraphs: c.paragraphs,
    cta: { label: "Accept invitation", url: input.link },
    afterCta: ["This invitation expires in seven days and can be used once. If you were not expecting it, you can ignore this email."],
    footer: c.footer,
  });
}

export function testEmail(input: { appUrl?: string }, overrides?: TemplateOverrides): RenderedEmail {
  const c = copy("test", {}, overrides);
  return build(c.subject, {
    preheader: "Your Checkmate email configuration works.",
    brand: checkmate(input.appUrl, c.logoUrl), tone: "success", badge: "Delivered", title: c.heading, paragraphs: c.paragraphs,
    footer: c.footer,
  });
}

// Realistic sample data for the settings preview and "send test" of each template.
export function sampleEmail(key: TemplateKey, appUrl: string, overrides?: TemplateOverrides): RenderedEmail {
  const base = appUrl.replace(/\/$/, ""), now = Date.now();
  const page: PageBrand = { companyName: "Acme Cloud", pageUrl: `${base}/status/public/sample`, timezone: "Etc/UTC" };
  const unsubscribeUrl = `${base}/status-subscription/unsubscribe?token=sample`;
  const alert = (down: boolean): MonitorAlert => ({
    type: down ? "monitor_down" : "monitor_up", severity: down ? "critical" : "success", clientHost: base,
    monitor: { id: "sample", name: "Public API", url: "https://api.example.com/health", type: "http", status: down ? "down" : "up" },
    content: { title: down ? "Public API is down" : "Public API is back up", summary: down ? "Request timed out after 30 seconds." : "Responded with HTTP 200 in 182 ms.", details: [], timestamp: new Date(now) },
  });
  switch (key) {
    case "passwordReset": return passwordResetEmail({ firstName: "Alex", link: `${base}/set-new-password/sample`, appUrl: base }, overrides);
    case "invitation": return invitationEmail({ link: `${base}/register/sample`, appUrl: base }, overrides);
    case "monitorDown": return monitorAlertEmail(alert(true), overrides);
    case "monitorUp": return monitorAlertEmail(alert(false), overrides);
    case "subscriptionConfirm": return subscriptionConfirmEmail(page, `${base}/status-subscription/confirm?token=sample`, overrides);
    case "subscriberDown": return subscriberStatusEmail(page, { monitorName: "Public API", event: "down", at: now, unsubscribeUrl }, overrides);
    case "subscriberUp": return subscriberStatusEmail(page, { monitorName: "Public API", event: "up", at: now, unsubscribeUrl }, overrides);
    case "subscriberMaintenance": return subscriberMaintenanceEmail(page, { name: "Database upgrade", start: new Date(now + 86_400_000).toISOString(), end: new Date(now + 90_000_000).toISOString(), services: ["Public API", "Dashboard"], unsubscribeUrl }, overrides);
    case "test": return testEmail({ appUrl: base }, overrides);
  }
}
