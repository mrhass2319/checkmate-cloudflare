import { describe, expect, it } from "vitest";
import { monitorAlertEmail, passwordResetEmail, safeAccent, sampleEmail, TEMPLATE_KEYS, subscriberMaintenanceEmail, subscriberStatusEmail, subscriptionConfirmEmail } from "../src/email-templates";

const page = { companyName: "Acme <script>alert(1)</script>", color: "#2563EB", pageUrl: "https://status.example.com", timezone: "Etc/UTC" };

describe("email templates", () => {
  it("escapes user-controlled names and falls back from unsafe accents", () => {
    const email = subscriptionConfirmEmail({ ...page, color: "red;background:url(x)" }, "https://app.example.com/status-subscription/confirm?token=a.b");
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("Acme &lt;script&gt;");
    expect(email.html).toContain("#13715B");
    expect(safeAccent("#2563eb")).toBe("#2563EB");
    expect(email.text).toContain("https://app.example.com/status-subscription/confirm?token=a.b");
  });

  it("links password resets to the client route and includes a text part", () => {
    const email = passwordResetEmail({ firstName: "Ada", link: "https://app.example.com/set-new-password/token-1" });
    expect(email.html).toContain('href="https://app.example.com/set-new-password/token-1"');
    expect(email.text).toContain("https://app.example.com/set-new-password/token-1");
  });

  it("does not expose internal check details to subscribers and always offers unsubscribe", () => {
    const email = subscriberStatusEmail(page, { monitorName: "API", event: "down", at: Date.UTC(2026, 0, 1), unsubscribeUrl: "https://app.example.com/status-subscription/unsubscribe?token=a.b" });
    expect(email.subject).toContain("API");
    expect(email.html).toContain("status-subscription/unsubscribe?token=a.b");
    expect(email.text).toContain("Unsubscribe");
  });

  it("describes repeating maintenance in its configured unit", () => {
    const email = subscriberMaintenanceEmail(page, { name: "DB", start: "2026-01-01T00:00:00Z", end: "2026-01-01T01:00:00Z", repeat: 2, durationUnit: "days", services: ["API"], unsubscribeUrl: "https://x.example/u" });
    expect(email.text).toMatch(/Repeats every 2 days/);
    expect(email.text).toContain("Starts: 1 Jan 2026, 00:00 UTC");
  });

  it("links monitor alerts to the matching client page", () => {
    const email = monitorAlertEmail({ type: "monitor_down", severity: "critical", monitor: { id: "m1", name: "<b>Edge</b>", url: "https://edge.example.com", type: "hardware", status: "down" }, content: { title: "Down", summary: "Edge is down", details: ["Timeout"], timestamp: new Date(0) }, clientHost: "https://app.example.com" });
    expect(email.html).toContain("https://app.example.com/infrastructure/m1");
    expect(email.html).toContain("&lt;b&gt;Edge&lt;/b&gt;");
  });

  it("applies admin copy with escaped placeholders, bold text and per-template logos", () => {
    const email = subscriberStatusEmail({ ...page, logoUrl: "https://app.example.com/page-logo" }, { monitorName: "API <v2>", event: "down", at: 0, unsubscribeUrl: "https://x.example/u" }, {
      subscriberDown: { subject: "{{service}} down at {{company}} {{unknown}}", heading: "Heads up", text: "<img src=x> **{{service}}** is down.\nLine two\n\nSecond", footer: "Footer one\nFooter two", logoUrl: "https://app.example.com/template-logo" },
    });
    expect(email.subject).toBe("API <v2> down at Acme <script>alert(1)</script> {{unknown}}");
    expect(email.html).toContain("&lt;img src=x&gt; <strong>API &lt;v2&gt;</strong> is down.<br>Line two");
    expect(email.html).toContain('src="https://app.example.com/template-logo"');
    expect(email.text).toContain("Footer two");
    expect(email.text).toContain("API <v2> is down.\nLine two\n\nSecond");
    expect(email.html).toContain("x.example/u");
  });

  it("falls back to defaults for blank overrides and renders every sample", () => {
    const email = passwordResetEmail({ firstName: "Ada", link: "https://app.example.com/r" }, { passwordReset: { subject: "  ", text: "" } });
    expect(email.subject).toBe("Reset your Checkmate password");
    expect(email.html).toContain("Hi Ada, we received a request");
    for (const key of TEMPLATE_KEYS) expect(sampleEmail(key, "https://app.example.com").html).toContain("</html>");
  });
});
