import { afterEach, describe, expect, it, vi } from "vitest";
import { connect } from "cloudflare:sockets";
import type { Store } from "../src/db";
import { callProbe } from "../src/probe-nodes";
import { encrypt } from "../src/crypto";
import { emailSettingsUpdates, sendSystemEmail } from "../src/email";
import { refreshMicrosoftSmtpToken } from "../src/microsoft-smtp-oauth";
import { sendSmtp } from "../src/smtp";

vi.mock("cloudflare:sockets", () => ({ connect: vi.fn() }));
vi.mock("../src/probe-nodes", async original => ({ ...(await original<typeof import("../src/probe-nodes")>()), callProbe: vi.fn() }));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
const sender = "sender@example.com", recipient = "recipient@example.com";
const message = { from: sender, to: recipient, name: "Checkmate ✅", subject: "Uptime ✅", html: "<p>Message</p>\r\n.\r\n" };
const relay = { hostname: "smtp.example.com", port: 587, implicitTls: false, credential: "sample-secret", user: sender, oauth: false };

function fakeSocket(greeting: string[], responses: string[][]) {
  let reader: ReadableStreamDefaultController<Uint8Array>;
  const writes: string[] = [];
  const enqueue = (chunks: string[]) => chunks.forEach(chunk => reader.enqueue(new TextEncoder().encode(chunk)));
  const startTls = vi.fn<() => Socket>();
  const close = vi.fn(async () => {});
  const socket = {
    readable: new ReadableStream<Uint8Array>({ start(controller) { reader = controller; enqueue(greeting); } }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        writes.push(new TextDecoder().decode(chunk));
        const reply = responses.shift();
        if (!reply) throw new Error("Unexpected command");
        enqueue(reply);
      },
    }),
    opened: Promise.resolve({}),
    closed: Promise.resolve(),
    close,
    startTls,
  } as unknown as Socket;
  return { socket, writes, startTls, close };
}
const accepted = [["250 Sender accepted\r\n"], ["251 Recipient accepted\r\n"], ["354 send data\r\n"], ["250 Queued\r\n"]];

describe("Worker SMTP", () => {
  it("uses STARTTLS before credentials, repeats EHLO and never writes an unescaped DATA delimiter", async () => {
    const plain = fakeSocket(["220 Re", "ady\r\n"], [["250-plain.example\r\n250 START", "TLS\r\n"], ["220 Go ahead\r\n"]]);
    const tls = fakeSocket([], [["250-tls.example\r\n250 AUTH PLAIN\r\n"], ["235 authenticated\r\n"], ...accepted]);
    plain.startTls.mockReturnValue(tls.socket);
    vi.mocked(connect).mockReturnValue(plain.socket);
    const result = await sendSmtp(relay, message);
    expect(connect).toHaveBeenCalledWith({ hostname: relay.hostname, port: 587 }, { secureTransport: "starttls", allowHalfOpen: false });
    expect(plain.writes).toEqual(["EHLO checkmate.invalid\r\n", "STARTTLS\r\n"]);
    expect(plain.socket.readable.locked).toBe(false);
    const [hello, auth, from, to, data, mime] = tls.writes;
    expect(hello).toBe("EHLO checkmate.invalid\r\n");
    expect(auth?.trim()).toBe(`AUTH PLAIN ${btoa(`\0${sender}\0${relay.credential}`)}`);
    expect([from, to, data]).toEqual([`MAIL FROM:<${sender}>\r\n`, `RCPT TO:<${recipient}>\r\n`, "DATA\r\n"]);
    expect(mime).toContain(`Message-ID: ${result.messageId}\r\n`);
    expect(mime).toContain(`\r\n\r\n${btoa(message.html)}\r\n.\r\n`);
    expect(tls.close).toHaveBeenCalledOnce();
  });

  it("sends a plain-text alternative and allow-listed list headers", async () => {
    const tls = fakeSocket(["220 Ready\r\n"], [["250-tls.example\r\n250 AUTH PLAIN\r\n"], ["235 authenticated\r\n"], ...accepted]);
    vi.mocked(connect).mockReturnValue(tls.socket);
    await sendSmtp({ ...relay, port: 465, implicitTls: true }, { ...message, text: "Plain body", headers: { "List-Unsubscribe": "<https://status.example.com/u?token=a.b>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
    const mime = tls.writes[5]!;
    expect(mime).toMatch(/Content-Type: multipart\/alternative; boundary="([^"]+)"/);
    expect(mime).toContain("List-Unsubscribe: <https://status.example.com/u?token=a.b>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n");
    expect(mime.indexOf("Content-Type: text/plain")).toBeLessThan(mime.indexOf("Content-Type: text/html"));
  });

  it("authenticates with XOAUTH2 over implicit TLS rather than sending a password", async () => {
    const tls = fakeSocket(["220 Ready\r\n"], [
      ["250-tls.example\r\n250 AUTH LOGIN XOAUTH2\r\n"], ["235 Authenticated\r\n"], ...accepted,
    ]);
    vi.mocked(connect).mockReturnValue(tls.socket);
    await sendSmtp({ ...relay, port: 465, implicitTls: true, oauth: true }, message);
    expect(connect).toHaveBeenCalledWith({ hostname: relay.hostname, port: 465 }, { secureTransport: "on", allowHalfOpen: false });
    expect(tls.startTls).not.toHaveBeenCalled();
    expect(tls.writes[1]).toBe(`AUTH XOAUTH2 ${btoa(`user=${sender}\x01auth=Bearer ${relay.credential}\x01\x01`)}\r\n`);
  });

  it("responds to an XOAUTH2 334 failure with an empty line and never leaks reply text", async () => {
    const tls = fakeSocket(["220 Ready\r\n"], [
      ["250-tls.example\r\n250 AUTH XOAUTH2\r\n"], ["334 sensitive challenge\r\n"], ["535 sensitive diagnostics\r\n"],
    ]);
    vi.mocked(connect).mockReturnValue(tls.socket);
    await expect(sendSmtp({ ...relay, port: 465, implicitTls: true, oauth: true }, message)).rejects.toThrow(/^SMTP authentication failed$/);
    expect(tls.writes).toEqual([
      "EHLO checkmate.invalid\r\n",
      `AUTH XOAUTH2 ${btoa(`user=${sender}\x01auth=Bearer ${relay.credential}\x01\x01`)}\r\n`, "\r\n",
    ]);
    expect(tls.close).toHaveBeenCalledOnce();
  });

  describe("Microsoft SMTP token refresh", () => {
    const bindings = {
      MICROSOFT_SMTP_CLIENT_ID: "a1b2c3d4-e5f6-4000-8000-0123456789ab",
      MICROSOFT_SMTP_REFRESH_TOKEN: "test-refresh-token",
    };
    it("obtains an access token from the consumer endpoint and sends only the access token over SMTP", async () => {
      const fetch = vi.fn().mockResolvedValue(Response.json({ access_token: "test-access-token", token_type: "Bearer" }));
      vi.stubGlobal("fetch", fetch);
      const plain = fakeSocket(["220 Ready\r\n"], [["250-smtp-mail.outlook.com\r\n250 STARTTLS\r\n"], ["220 Ready\r\n"]]);
      const tls = fakeSocket([], [["250-smtp-mail.outlook.com\r\n250 AUTH XOAUTH2\r\n"], ["235 Authenticated\r\n"], ...accepted]);
      plain.startTls.mockReturnValue(tls.socket);
      vi.mocked(connect).mockReturnValue(plain.socket);
      await send(storeFor({
        systemEmailTransport: "smtp", systemEmailHost: "smtp-mail.outlook.com", systemEmailAuth: "microsoft-oauth2", systemEmailAddress: sender,
      }, bindings));
      const [url, options] = fetch.mock.calls[0]!;
      expect(url).toBe("https://login.microsoftonline.com/consumers/oauth2/v2.0/token");
      expect(options.redirect).toBe("manual");
      expect(Object.fromEntries(options.body as URLSearchParams)).toEqual({
        client_id: bindings.MICROSOFT_SMTP_CLIENT_ID,
        refresh_token: bindings.MICROSOFT_SMTP_REFRESH_TOKEN,
        grant_type: "refresh_token",
        scope: "https://outlook.office.com/SMTP.Send offline_access",
      });
      expect(tls.writes[1]).toBe(`AUTH XOAUTH2 ${btoa(`user=${sender}\x01auth=Bearer test-access-token\x01\x01`)}\r\n`);
    });

    it("uses the fixed common endpoint for Microsoft 365 and rejects redirects, oversized responses and lookalike hosts", async () => {
      const fetch = vi.fn()
        .mockResolvedValueOnce(new Response("sensitive provider diagnostics", { status: 302, headers: { Location: "https://unrelated.example.com" } }))
        .mockResolvedValueOnce(new Response("x".repeat(33_000), { status: 200 }));
      vi.stubGlobal("fetch", fetch);
      await expect(refreshMicrosoftSmtpToken("smtp.office365.com", { ...bindings, MICROSOFT_SMTP_CLIENT_SECRET: "test-client-secret" }))
        .rejects.toThrow(/^Microsoft SMTP token refresh failed$/);
      expect(fetch.mock.calls[0]?.[0]).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/token");
      expect(fetch.mock.calls[0]?.[1].body.get("client_secret")).toBe("test-client-secret");
      await expect(refreshMicrosoftSmtpToken("smtp.office365.com", bindings)).rejects.toThrow(/^Microsoft SMTP token refresh failed$/);
      await expect(refreshMicrosoftSmtpToken("smtp.office365.com.example.com", bindings)).rejects.toThrow("official Outlook SMTP hosts");
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(connect).not.toHaveBeenCalled();
    });
  });

  it.each([
    [["250-tls.example\r\n250 AUTH PLAIN\r\n"], undefined, ["EHLO checkmate.invalid\r\n"]],
    [["250-tls.example\r\n250 STARTTLS\r\n"], ["220 Upgrade\r\n250 Unsolicited\r\n"], ["EHLO checkmate.invalid\r\n", "STARTTLS\r\n"]],
    [["250-tls.example\r\n250 " + "x".repeat(17_000) + "\r\n"], undefined, ["EHLO checkmate.invalid\r\n"]],
  ])("closes failed or oversized STARTTLS negotiations before auth", async (hello, start, commands) => {
    const plain = fakeSocket(["220 Ready\r\n"], start ? [hello, start] : [hello]);
    vi.mocked(connect).mockReturnValue(plain.socket);
    await expect(sendSmtp(relay, message)).rejects.toThrow("STARTTLS negotiation failed");
    expect(plain.writes).toEqual(commands);
    expect(plain.startTls).not.toHaveBeenCalled();
    expect(plain.close).toHaveBeenCalledOnce();
  });
});

const saved = {
  systemEmailAddress: sender, systemEmailHost: "smtp.example.com", systemEmailPort: 587,
  systemEmailPassword: await encrypt(key, "sample-secret"), pagespeedApiKey: "unrelated-secret",
};
const storeFor = (settings: Record<string, unknown>, env: Record<string, unknown> = {}) => ({
  settings: async () => settings,
  docs: async () => [],
  env: { ENCRYPTION_KEY: key, ...env },
}) as unknown as Store;
const send = (store: Store, overrides?: unknown, to = recipient) => sendSystemEmail(store, to, message.subject, message.html, overrides);

describe("email transport selection", () => {
  it("rejects port 25 and consumer Outlook password mode before network access", async () => {
    await expect(send(storeFor(saved), { systemEmailTransport: "smtp", systemEmailPort: 25 })).rejects.toThrow("port 25");
    await expect(send(storeFor(saved), {
      systemEmailTransport: "smtp", systemEmailHost: "smtp-mail.outlook.com",
    })).rejects.toThrow("Outlook SMTP requires XOAUTH2");
    await expect(send(storeFor(saved), {}, `${recipient}\r\nBcc: other@example.com`)).rejects.toThrow("recipient");
    expect(connect).not.toHaveBeenCalled();
    expect(callProbe).not.toHaveBeenCalled();
  });

  it("preserves an existing private-node setup and forwards only email configuration", async () => {
    vi.mocked(callProbe).mockResolvedValue({ messageId: "probe-id" });
    const store = storeFor(saved, { PROBE_URL: "https://probe.example.com", PROBE_SECRET: "test-secret" });
    await expect(send(store, { pagespeedApiKey: "ignored", systemEmailPassword: "" })).resolves.toEqual({ messageId: "probe-id" });
    const config = vi.mocked(callProbe).mock.calls[0]?.[2].config;
    expect(config).toEqual({
      systemEmailAddress: sender, systemEmailHost: "smtp.example.com", systemEmailPort: 587, systemEmailPassword: "sample-secret",
    });
  });

  it("sends via the fixed Resend HTTPS endpoint and never borrows a different transport's secret", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    await expect(send(storeFor(saved), { systemEmailTransport: "resend" })).rejects.toThrow("Resend API key is required");
    expect(fetch).not.toHaveBeenCalled();
    const updates = await emailSettingsUpdates(saved, {
      systemEmailTransport: "resend", systemEmailPassword: "test-resend-key",
    }, key);
    expect(updates.systemEmailPassword).toMatch(/^v1\./);
    await send(storeFor({ ...saved, ...updates }));
    expect(fetch).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({
      method: "POST",
      redirect: "manual",
      headers: { Authorization: "Bearer test-resend-key", "Content-Type": "application/json" },
      body: JSON.stringify({ from: sender, to: [recipient], subject: message.subject, html: message.html }),
    }));
    expect(callProbe).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(await emailSettingsUpdates(saved, { systemEmailHost: "different.example.com" }, key)).toMatchObject({ systemEmailPassword: null });
    fetch.mockResolvedValueOnce(new Response("sensitive provider diagnostics", { status: 307, headers: { Location: "https://unrelated.example.com" } }));
    await expect(send(storeFor({ ...saved, ...updates }))).rejects.toThrow(/^Resend email delivery failed$/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
