import { discardResponse, readLookupBody } from "./public-lookup-http";
import { HttpError } from "./utils";

export type MicrosoftSmtpBindings = {
  MICROSOFT_SMTP_CLIENT_ID?: string;
  MICROSOFT_SMTP_CLIENT_SECRET?: string;
  MICROSOFT_SMTP_REFRESH_TOKEN?: string;
};

const audiences = new Map([
  ["smtp-mail.outlook.com", "consumers"],
  ["smtp.office365.com", "common"],
]);

export const isMicrosoftSmtp = (hostname: string) => audiences.has(hostname);

export async function refreshMicrosoftSmtpToken(hostname: string, env: MicrosoftSmtpBindings) {
  const audience = audiences.get(hostname);
  if (!audience) throw new HttpError(400, "Microsoft token refresh is only supported for the official Outlook SMTP hosts");
  const { MICROSOFT_SMTP_CLIENT_ID: id, MICROSOFT_SMTP_REFRESH_TOKEN: refreshToken, MICROSOFT_SMTP_CLIENT_SECRET: secret } = env;
  if (!id || !refreshToken) throw new HttpError(400, "Microsoft SMTP refresh bindings are not configured");
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) || refreshToken.length > 16_384 || (secret?.length ?? 0) > 1024) {
    throw new HttpError(400, "Microsoft SMTP refresh bindings are invalid");
  }
  const body = new URLSearchParams({
    client_id: id,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    scope: "https://outlook.office.com/SMTP.Send offline_access",
  });
  if (secret) body.set("client_secret", secret);
  try {
    const response = await fetch(`https://login.microsoftonline.com/${audience}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      discardResponse(response);
    } else {
      const { access_token: token, token_type: type } = JSON.parse(new TextDecoder().decode(await readLookupBody(response, 32_768)));
      if (typeof type === "string" && type.toLowerCase() === "bearer" && typeof token === "string" && /^[!-~]{1,8192}$/.test(token)) {
        return token;
      }
    }
  } catch { /* Do not expose Microsoft OAuth responses or secret bindings. */ }
  throw new HttpError(502, "Microsoft SMTP token refresh failed");
}
