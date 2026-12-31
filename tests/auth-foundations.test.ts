import type { Cookies } from "@sveltejs/kit";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse, ValidationError } from "../src/lib/server/errors.ts";
import { sendWelcome } from "../src/lib/server/features/accounts/mails.ts";
import {
  hashPassword,
  needsRehash,
  passwordProblems,
  verifyPassword,
} from "../src/lib/server/features/accounts/passwords.ts";
import { outbox } from "../src/lib/server/features/notifications/mail.ts";
import { readGrants, writeGrants } from "../src/lib/server/http/grants.ts";
import { drain, enqueue, stopBoss } from "../src/lib/server/queue/boss.ts";
import { checkbox, email, maxLength, text } from "../src/lib/schemas/fields.ts";
import { z } from "zod";
import { afterAll } from "vitest";
import { createUser, useCleanDatabase } from "./db.ts";

useCleanDatabase();
afterAll(() => stopBoss({ graceful: false }));

const recorded = JSON.parse(readFileSync(new URL("./fixtures/passwords.json", import.meta.url), "utf8")) as {
  hash: { password: string; encoded: string };
  validation: { email: string; password: string; messages: string[] }[];
};

export function fakeCookies(): Cookies {
  const jar = new Map<string, string>();
  return {
    get: (name: string) => jar.get(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
    serialize: () => "",
  } as unknown as Cookies;
}

describe("passwords", () => {
  it("hashes with Argon2id and verifies only the right password", async () => {
    const stored = await hashPassword("geheim-genug");
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(needsRehash(stored)).toBe(false);
    expect(await verifyPassword("geheim-genug", stored)).toBe(true);
    expect(await verifyPassword("falsch", stored)).toBe(false);
  });

  it("verifies a pbkdf2_sha256 hash and asks for a re-hash", async () => {
    expect(await verifyPassword(recorded.hash.password, recorded.hash.encoded)).toBe(true);
    expect(await verifyPassword("falsch", recorded.hash.encoded)).toBe(false);
    expect(needsRehash(recorded.hash.encoded)).toBe(true);
    expect(await verifyPassword("x", "!unusable")).toBe(false);
  });

  it.each(recorded.validation)("validates $password", ({ email: address, password, messages }) => {
    expect(passwordProblems(password, { username: address, email: address })).toEqual(messages);
  });
});

describe("schemas", () => {
  const schema = z.object({ name: text(60), mail: email(), terms: checkbox("Bitte bestätigen.") });

  it("reports the German messages per field", () => {
    try {
      parse(schema, { name: "x".repeat(61), mail: "kein", terms: undefined });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).fields).toEqual({
        name: ["Bitte sicherstellen, dass der Wert aus höchstens 60 Zeichen besteht. (Er besteht aus 61 Zeichen.)"],
        mail: ["Bitte gültige E-Mail-Adresse eingeben."],
        terms: ["Bitte bestätigen."],
      });
    }
  });

  it("requires non-empty text, lower-cases e-mail and exposes limits", () => {
    expect(() => parse(schema, { name: "  ", mail: "a@b.de", terms: "on" })).toThrow(
      "Dieses Feld ist zwingend erforderlich.",
    );
    expect(parse(schema, { name: " Laptop ", mail: " A@B.de ", terms: "on" })).toEqual({
      name: "Laptop",
      mail: "a@b.de",
      terms: true,
    });
    expect(maxLength(text(60))).toBe(60);
    expect(maxLength(email())).toBe(254);
  });
});

describe("grants", () => {
  it("round-trips signed grants and ignores tampering", () => {
    const cookies = fakeCookies();
    writeGrants(cookies, { inviter: { id: 3, key: "abc" } });
    expect(readGrants(cookies)).toEqual({ inviter: { id: 3, key: "abc" } });
    const [payload, signature] = cookies.get("grants")!.split(".");
    const forged = Buffer.from(JSON.stringify({ inviter: { id: 1, key: "abc" } })).toString("base64url");
    cookies.set("grants", `${forged}.${signature}`, { path: "/" });
    expect(readGrants(cookies)).toEqual({});
    cookies.set("grants", `${payload}.${signature}`, { path: "/" });
    writeGrants(cookies, {});
    expect(cookies.get("grants")).toBeUndefined();
  });
});

describe("mails", () => {
  it("sends the welcome mail through the queue", async () => {
    outbox.length = 0;
    const user = await createUser({ email: "neu@example.com" });
    await enqueue(sendWelcome, { userId: user.id }, { key: `welcome:${user.id}` });
    await drain(sendWelcome);
    expect(outbox.map((mail) => [mail.to, mail.subject])).toEqual([["neu@example.com", "Willkommen bei jobklick.it"]]);
  });
});
