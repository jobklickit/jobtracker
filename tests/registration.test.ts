// Registration is closed except through a user's invitation link (/invite/<key>).
import type { Cookies } from "@sveltejs/kit";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "../src/lib/server/db/schema/index.ts";
import { checkPassword } from "../src/lib/server/features/accounts/credentials.ts";
import { sendWelcome } from "../src/lib/server/features/accounts/mails.ts";
import {
  INVITATION_GONE,
  INVITATION_NEEDED,
  invitedBy,
  inviterForKey,
  register,
} from "../src/lib/server/features/accounts/registration.ts";
import { outbox } from "../src/lib/server/features/notifications/mail.ts";
import { takeFlash } from "../src/lib/server/http/flash.ts";
import { readGrants, writeGrants } from "../src/lib/server/http/grants.ts";
import { drain, stopBoss } from "../src/lib/server/queue/boss.ts";
import { load as openInvitation } from "../src/routes/(public)/invite/[key]/+page.server.ts";
import { actions, load as openRegister } from "../src/routes/(public)/register/+page.server.ts";
import { createUser, db, useCleanDatabase } from "./db.ts";

useCleanDatabase();
afterAll(() => stopBoss({ graceful: false }));

const GOOD = { password1: "Sommer-Regen-42", password2: "Sommer-Regen-42", terms: "on" };

function fakeCookies(): Cookies {
  const jar = new Map<string, string>();
  return {
    get: (name: string) => jar.get(name),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  } as unknown as Cookies;
}

/** Where a page's load or action sends a signed-out browser (what it threw), or undefined. */
async function sentTo(call: (event: never) => unknown, event: Record<string, unknown>) {
  try {
    await call({ locals: { user: null }, url: new URL("http://app.test/register"), ...event } as never);
    return undefined;
  } catch (thrown) {
    return (thrown as { location?: string }).location;
  }
}

describe("invitation links", () => {
  it("open the registration and remember who invited", async () => {
    const inviter = await createUser({ inviteKey: "k3y" });
    const cookies = fakeCookies();
    expect(await sentTo(openInvitation, { params: { key: "k3y" }, cookies })).toBe("/register");
    expect(readGrants(cookies)).toEqual({ inviter: { id: inviter.id, key: "k3y" } });
    expect(await sentTo(openRegister, { cookies })).toBeUndefined();
    expect(await invitedBy(db, readGrants(cookies))).toEqual({ inviterId: inviter.id });
  });

  it("stop working once renewed or when the inviter's account is deactivated", async () => {
    const inviter = await createUser({ inviteKey: "new" });
    expect(await inviterForKey(db, "wrong")).toBeNull();
    expect(await invitedBy(db, { inviter: { id: inviter.id, key: "old" } })).toEqual({ refused: INVITATION_GONE });
    await db.update(schema.users).set({ isActive: false });
    expect(await inviterForKey(db, "new")).toBeNull();
    expect(await invitedBy(db, { inviter: { id: inviter.id, key: "new" } })).toEqual({ refused: INVITATION_GONE });

    const cookies = fakeCookies();
    expect(await sentTo(openInvitation, { params: { key: "new" }, cookies })).toBe("/login");
    expect(takeFlash(cookies)).toEqual([{ text: INVITATION_GONE, kind: "error" }]);
  });

  it("are the only way in: neither the page nor a direct post works without one", async () => {
    for (const grants of [{}, { inviter: { id: 1, key: "made-up" } }]) {
      const cookies = fakeCookies();
      writeGrants(cookies, grants);
      const refused = grants.inviter ? INVITATION_GONE : INVITATION_NEEDED;
      expect(await sentTo(openRegister, { cookies })).toBe("/login");
      expect(takeFlash(cookies)).toEqual([{ text: refused, kind: "error" }]);
      const body = new URLSearchParams({ email: "x@example.com", ...GOOD });
      const request = new Request("http://app.test/register", { method: "POST", body });
      expect(await sentTo(actions.default, { cookies, request })).toBe("/login");
    }
    expect(await db.select().from(schema.users)).toEqual([]);
  });
});

describe("registration", () => {
  it("creates user, password and profile, then queues the welcome mail", async () => {
    outbox.length = 0;
    const inviter = await createUser();
    const userId = await register(db, inviter.id, { email: " Neu@Example.com ", ...GOOD });

    const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
    expect(user).toMatchObject({ email: "neu@example.com", invitedById: inviter.id });
    expect(await checkPassword(db, userId, GOOD.password1)).toBe(true);
    const [profile] = await db.select().from(schema.profiles).where(eq(schema.profiles.userId, userId));
    expect(profile?.onboardingStep).toBe(1);
    await drain(sendWelcome);
    expect(outbox.map((mail) => mail.to)).toEqual(["neu@example.com"]);
  });

  it("reports the old form's messages", async () => {
    const inviter = await createUser({ email: "taken@example.com" });
    const errors = async (input: Record<string, string>) => {
      try {
        await register(db, inviter.id, input);
        return null;
      } catch (err) {
        return (err as { fields: Record<string, string[]> }).fields;
      }
    };
    expect(await errors({ email: "TAKEN@example.com", ...GOOD })).toEqual({
      email: ["Mit dieser E-Mail gibt es schon ein Konto. Melde dich an."],
    });
    expect(await errors({ email: "x@example.com", ...GOOD, password2: "anders-anders" })).toEqual({
      password2: ["Die Passwörter stimmen nicht überein."],
    });
    expect(
      await errors({
        email: "anna.mueller@example.com",
        ...GOOD,
        password1: "annamueller1",
        password2: "annamueller1",
      }),
    ).toEqual({
      password1: ["Das Passwort ist zu ähnlich zu E-Mail-Adresse."],
    });
    expect(await errors({ email: "x@example.com", password1: GOOD.password1, password2: GOOD.password2 })).toEqual({
      terms: ["Bitte bestätige das, um ein Konto anzulegen."],
    });
    expect(await db.select().from(schema.users)).toHaveLength(1);
  });
});
