import { connect } from "cloudflare:sockets";
import { HttpError } from "./utils";

type Message = { from: string; to: string; name: string; subject: string; html: string; text?: string; headers?: Record<string, string> };
type Options = { hostname: string; port: number; implicitTls: boolean; user: string; credential: string; oauth: boolean };
type Reply = { code: number; lines: string[] };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_REPLY = 16_384;
const MAX_LINE = 2_048;
const MAX_LINES = 64;

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
const encode = (text: string) => base64(encoder.encode(text));

function header(text: string) {
  let chunk = "", size = 0;
  const words: string[] = [];
  for (const character of text) {
    const bytes = encoder.encode(character).length;
    if (size + bytes > 42) {
      words.push(`=?UTF-8?B?${encode(chunk)}?=`);
      chunk = ""; size = 0;
    }
    chunk += character;
    size += bytes;
  }
  if (chunk) words.push(`=?UTF-8?B?${encode(chunk)}?=`);
  return words.join("\r\n ");
}

function mime(message: Message, messageId: string) {
  const from = message.name ? `${header(message.name)} <${message.from}>` : `<${message.from}>`;
  // Base64 MIME lines cannot begin with a dot or contain the SMTP DATA terminator.
  const lines = (text: string) => encode(text).match(/.{1,76}/g)?.join("\r\n") ?? "";
  const extra = Object.entries(message.headers ?? {}).map(([name, value]) => `${name}: ${value}\r\n`).join("");
  const head = `From: ${from}\r\nTo: <${message.to}>\r\nSubject: ${header(message.subject)}\r\nDate: ${new Date().toUTCString()}\r\nMessage-ID: ${messageId}\r\n${extra}MIME-Version: 1.0\r\n`;
  if (message.text === undefined) return `${head}Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines(message.html)}\r\n.\r\n`;
  const boundary = `cm-${crypto.randomUUID()}`;
  const part = (type: string, text: string) => `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines(text)}\r\n`;
  return `${head}Content-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n${part("text/plain", message.text)}${part("text/html", message.html)}--${boundary}--\r\n.\r\n`;
}

class Session {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  private buffer = new Uint8Array(0);

  constructor(socket: Socket) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }

  async reply(): Promise<Reply> {
    const lines: string[] = [];
    let code: number | undefined, length = 0;
    while (lines.length < MAX_LINES) {
      let end = this.buffer.indexOf(10);
      while (end === -1) {
        if (this.buffer.length >= MAX_LINE) throw new Error("SMTP reply exceeds limits");
        const { value, done } = await this.reader.read();
        if (done || !value) throw new Error("SMTP server closed the connection");
        if (this.buffer.length + value.length > MAX_REPLY) throw new Error("SMTP reply exceeds limits");
        const joined = new Uint8Array(this.buffer.length + value.length);
        joined.set(this.buffer);
        joined.set(value, this.buffer.length);
        this.buffer = joined;
        end = this.buffer.indexOf(10);
      }
      length += end + 1;
      if (end + 1 > MAX_LINE || length > MAX_REPLY) throw new Error("SMTP reply exceeds limits");
      const line = decoder.decode(this.buffer.subarray(0, end + 1));
      this.buffer = this.buffer.subarray(end + 1);
      const match = /^([2-5]\d{2})(?:([ -])([^\r\n]*))?\r\n$/.exec(line);
      if (!match || (code !== undefined && code !== Number(match[1]))) throw new Error("Invalid SMTP reply");
      code = Number(match[1]);
      lines.push(match[3] ?? "");
      if (match[2] !== "-") {
        if (this.buffer.length) throw new Error("Unexpected pipelined SMTP reply");
        return { code, lines };
      }
    }
    throw new Error("SMTP reply exceeds limits");
  }

  async send(text: string) {
    await this.writer.write(encoder.encode(text));
  }

  release() {
    this.reader.releaseLock();
    this.writer.releaseLock();
  }
}

function requireCode(reply: Reply, step: string, ...expected: number[]) {
  if (!expected.includes(reply.code)) throw new Error(`SMTP ${step} failed (${reply.code})`);
  return reply;
}

export async function sendSmtp(options: Options, message: Message, open: typeof connect = connect, timeoutMs = 15_000) {
  if (options.port === 25) throw new Error("SMTP port 25 is not supported on Cloudflare Workers");
  const messageId = `<${crypto.randomUUID()}@${message.from.split("@")[1]}>`;
  let socket: Socket | undefined, session: Session | undefined;
  let stage = "connection";
  const deadline = AbortSignal.timeout(timeoutMs);
  let onTimeout: (() => void) | undefined;
  const expired = new Promise<never>((_, reject) => {
    onTimeout = () => reject(new Error("SMTP delivery timed out"));
    deadline.addEventListener("abort", onTimeout, { once: true });
  });
  try {
    return await Promise.race([expired, (async () => {
      socket = open({ hostname: options.hostname, port: options.port }, { secureTransport: options.implicitTls ? "on" : "starttls", allowHalfOpen: false });
      void socket.closed.catch(() => {});
      await socket.opened;
      deadline.throwIfAborted();
      session = new Session(socket);
      requireCode(await session.reply(), "greeting", 220);
      const command = async (text: string) => {
        deadline.throwIfAborted();
        await session!.send(`${text}\r\n`);
        return session!.reply();
      };
      stage = options.implicitTls ? "TLS session" : "STARTTLS negotiation";
      if (!options.implicitTls) {
        const initial = requireCode(await command("EHLO checkmate.invalid"), "EHLO", 250);
        if (!initial.lines.slice(1).some(line => /^STARTTLS(?:\s|$)/i.test(line))) throw new Error("SMTP server does not offer STARTTLS");
        requireCode(await command("STARTTLS"), "STARTTLS", 220);
        deadline.throwIfAborted();
        session.release();
        session = undefined;
        socket = socket.startTls();
        void socket.closed.catch(() => {});
        await socket.opened;
        deadline.throwIfAborted();
        session = new Session(socket);
      }
      const hello = requireCode(await command("EHLO checkmate.invalid"), "TLS EHLO", 250);
      const mechanisms = hello.lines.slice(1).flatMap(line => /^AUTH[ =](.*)$/i.exec(line)?.[1]?.toUpperCase().split(/\s+/) ?? []);
      stage = "authentication";
      if (options.oauth) {
        if (!mechanisms.includes("XOAUTH2")) throw new Error("SMTP server does not offer XOAUTH2");
        const sasl = encode(`user=${options.user}\x01auth=Bearer ${options.credential}\x01\x01`);
        const reply = await command(`AUTH XOAUTH2 ${sasl}`);
        if (reply.code === 334) await command("");
        requireCode(reply, "authentication", 235);
      } else if (mechanisms.includes("PLAIN")) {
        requireCode(await command(`AUTH PLAIN ${encode(`\0${options.user}\0${options.credential}`)}`), "authentication", 235);
      } else if (mechanisms.includes("LOGIN")) {
        requireCode(await command("AUTH LOGIN"), "LOGIN challenge", 334);
        requireCode(await command(encode(options.user)), "LOGIN user", 334);
        requireCode(await command(encode(options.credential)), "authentication", 235);
      } else {
        throw new Error("SMTP server does not offer supported password authentication");
      }
      stage = "message submission";
      requireCode(await command(`MAIL FROM:<${message.from}>`), "sender", 250);
      requireCode(await command(`RCPT TO:<${message.to}>`), "recipient", 250, 251);
      requireCode(await command("DATA"), "DATA", 354);
      deadline.throwIfAborted();
      await session.send(mime(message, messageId));
      requireCode(await session.reply(), "message acceptance", 250);
      return { messageId };
    })()]);
  } catch {
    // Neither server reply text nor socket errors are safe to expose alongside stored credentials.
    throw new HttpError(deadline.aborted ? 504 : 502, deadline.aborted ? "SMTP delivery timed out" : `SMTP ${stage} failed`);
  } finally {
    if (onTimeout) deadline.removeEventListener("abort", onTimeout);
    session?.release();
    void socket?.close().catch(() => {});
  }
}
