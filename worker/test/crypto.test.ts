import { describe, expect, it } from "vitest";
import { decrypt, encrypt, hashPassword, signJwt, verifyJwt, verifyPassword } from "../src/crypto";

const key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

describe("credential cryptography", () => {
  it("hashes and verifies passwords without storing plaintext", async () => {
    const encoded = await hashPassword("CorrectHorse9");
    expect(encoded).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(encoded).not.toContain("CorrectHorse9");
    expect(await verifyPassword("CorrectHorse9", encoded)).toBe(true);
    expect(await verifyPassword("WrongHorse9", encoded)).toBe(false);
    expect(await verifyPassword("CorrectHorse9", "not-a-hash")).toBe(false);
  });

  it("round-trips encrypted credentials and rejects tampering", async () => {
    const encrypted = await encrypt(key, "secret-token");
    expect(encrypted).not.toContain("secret-token");
    expect(await decrypt(key, encrypted)).toBe("secret-token");
    const tampered = `${encrypted.slice(0, -2)}aa`;
    await expect(decrypt(key, tampered)).rejects.toThrow();
  });

  it("verifies JWT signatures and expiration", async () => {
    const token = await signJwt({ sub: "user", exp: Math.floor(Date.now() / 1000) + 60 }, key);
    expect((await verifyJwt(token, key))?.sub).toBe("user");
    expect(await verifyJwt(token, `${key}x`)).toBeNull();
    expect(await verifyJwt(`${token.slice(0, -1)}${token.endsWith("x") ? "y" : "x"}`, key)).toBeNull();
    const [header, body, signature] = token.split(".");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = signature!.at(-1)!;
    const nonCanonicalSignature = `${signature!.slice(0, -1)}${alphabet[alphabet.indexOf(last) ^ 1]}`;
    expect(await verifyJwt(`${header}.${body}.${nonCanonicalSignature}`, key)).toBeNull();
    const expired = await signJwt({ sub: "user", exp: Math.floor(Date.now() / 1000) - 1 }, key);
    expect(await verifyJwt(expired, key)).toBeNull();
  });
});
