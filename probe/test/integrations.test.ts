import { describe, expect, it } from "vitest";
import { extractExpiry } from "../src/integrations.js";

describe("WHOIS expiry parsing", () => {
  it("normalizes common registry date formats", () => {
    expect(extractExpiry({ "Expiry Date": "2027-04-03T00:00:00Z" })).toBe("2027-04-03T00:00:00.000Z");
    expect(extractExpiry({ "paid-till": "03-Apr-2027" })).toBe("2027-04-03T00:00:00.000Z");
    expect(extractExpiry({ "Registration Expiration": "2027-Apr-03." })).toBe("2027-04-03T00:00:00.000Z");
  });
  it("returns null for absent or invalid dates", () => {
    expect(extractExpiry({})).toBeNull();
    expect(extractExpiry({ "Expiry Date": "not-a-date" })).toBeNull();
  });
});
