import assert from "node:assert/strict";
import { mock, test } from "node:test";
import {
  checkAdminPasswordResetEmailReadiness,
  sendAdminPasswordResetEmail,
  sendEmailLoginCodeEmail,
  sendPasswordSetupCodeEmail,
} from "./housekeeping-delivery";

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test("admin password reset email readiness requires a Resend API key", async () => {
  const previousKey = process.env.RESEND_API_KEY;
  const previousFrom = process.env.QUICKPROP_EMAIL_FROM;
  delete process.env.RESEND_API_KEY;
  process.env.QUICKPROP_EMAIL_FROM = "QuickProp <reset@example.test>";

  try {
    assert.deepEqual(await checkAdminPasswordResetEmailReadiness(), {
      ready: false,
      reason: "resend_credentials_missing",
    });
  } finally {
    restoreEnv("RESEND_API_KEY", previousKey);
    restoreEnv("QUICKPROP_EMAIL_FROM", previousFrom);
  }
});

test("admin password reset email readiness does not query domains, allowing sending-only keys", async () => {
  const previousKey = process.env.RESEND_API_KEY;
  const previousFrom = process.env.QUICKPROP_EMAIL_FROM;
  process.env.RESEND_API_KEY = "test-sending-only-key";
  process.env.QUICKPROP_EMAIL_FROM = "QuickProp <reset@example.test>";
  const fetchMock = mock.method(
    globalThis,
    "fetch",
    async (): Promise<Response> => {
      throw new Error("Readiness must not query the full-access domains endpoint");
    },
  );

  try {
    assert.deepEqual(await checkAdminPasswordResetEmailReadiness(), { ready: true });
    assert.equal(fetchMock.mock.callCount(), 0);
  } finally {
    fetchMock.mock.restore();
    restoreEnv("RESEND_API_KEY", previousKey);
    restoreEnv("QUICKPROP_EMAIL_FROM", previousFrom);
  }
});

test("admin password reset email sends through Resend with an idempotency key", async () => {
  const previousKey = process.env.RESEND_API_KEY;
  const previousFrom = process.env.QUICKPROP_EMAIL_FROM;
  process.env.RESEND_API_KEY = "test-resend-key";
  process.env.QUICKPROP_EMAIL_FROM = "QuickProp <reset@example.test>";
  const fetchMock = mock.method(
    globalThis,
    "fetch",
    async (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ): Promise<Response> => {
      assert.equal(String(input), "https://api.resend.com/emails");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), "Bearer test-resend-key");
      assert.equal(headers.get("idempotency-key"), "reset-request-42");
      const body = JSON.parse(String(init?.body)) as {
        from: string;
        to: string[];
        subject: string;
        text: string;
        html: string;
      };
      assert.equal(body.from, "QuickProp <reset@example.test>");
      assert.deepEqual(body.to, ["admin@example.test"]);
      assert.match(body.text, /https:\/\/quickprop\.example\.test\/reset/);
      assert.match(body.html, /https:\/\/quickprop\.example\.test\/reset/);
      return Response.json({ id: "resend-message-42" });
    },
  );

  try {
    assert.deepEqual(
      await sendAdminPasswordResetEmail(
        "admin@example.test",
        "https://quickprop.example.test/reset",
        "reset-request-42",
      ),
      { status: "sent", providerMessageId: "resend-message-42" },
    );
  } finally {
    fetchMock.mock.restore();
    restoreEnv("RESEND_API_KEY", previousKey);
    restoreEnv("QUICKPROP_EMAIL_FROM", previousFrom);
  }
});

test("initial password setup email sends a short-lived code instead of a link", async () => {
  const previousKey = process.env.RESEND_API_KEY;
  const previousFrom = process.env.QUICKPROP_EMAIL_FROM;
  process.env.RESEND_API_KEY = "test-resend-key";
  process.env.QUICKPROP_EMAIL_FROM = "QuickProp <reset@example.test>";
  const fetchMock = mock.method(
    globalThis,
    "fetch",
    async (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ): Promise<Response> => {
      assert.equal(String(input), "https://api.resend.com/emails");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("idempotency-key"), "password-setup-42");
      const body = JSON.parse(String(init?.body)) as {
        to: string[];
        subject: string;
        text: string;
        html: string;
      };
      assert.deepEqual(body.to, ["agent@example.test"]);
      assert.match(body.subject, /password setup code/i);
      assert.match(body.text, /48290173/);
      assert.match(body.html, /48290173/);
      assert.doesNotMatch(body.text, /https?:\/\//);
      return Response.json({ id: "resend-setup-42" });
    },
  );

  try {
    assert.deepEqual(
      await sendPasswordSetupCodeEmail(
        "agent@example.test",
        "New Agent",
        "48290173",
        "password-setup-42",
      ),
      { status: "sent", providerMessageId: "resend-setup-42" },
    );
  } finally {
    fetchMock.mock.restore();
    restoreEnv("RESEND_API_KEY", previousKey);
    restoreEnv("QUICKPROP_EMAIL_FROM", previousFrom);
  }
});

test("email sign-in sends a one-time code through the configured email provider", async () => {
  const previousKey = process.env.RESEND_API_KEY;
  const previousFrom = process.env.QUICKPROP_EMAIL_FROM;
  process.env.RESEND_API_KEY = "test-resend-key";
  process.env.QUICKPROP_EMAIL_FROM = "QuickProp <login@example.test>";
  const fetchMock = mock.method(
    globalThis,
    "fetch",
    async (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ): Promise<Response> => {
      assert.equal(String(input), "https://api.resend.com/emails");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("idempotency-key"), "email-login-42");
      const body = JSON.parse(String(init?.body)) as {
        from: string;
        to: string[];
        subject: string;
        text: string;
        html: string;
      };
      assert.equal(body.from, "QuickProp <login@example.test>");
      assert.deepEqual(body.to, ["agent@example.test"]);
      assert.match(body.subject, /sign-in code/i);
      assert.match(body.text, /00429017/);
      assert.match(body.text, /expires in 10 minutes/i);
      assert.match(body.html, /00429017/);
      return Response.json({ id: "resend-email-login-42" });
    },
  );

  try {
    assert.deepEqual(
      await sendEmailLoginCodeEmail(
        "agent@example.test",
        "QuickProp Agent",
        "00429017",
        "email-login-42",
      ),
      { status: "sent", providerMessageId: "resend-email-login-42" },
    );
  } finally {
    fetchMock.mock.restore();
    restoreEnv("RESEND_API_KEY", previousKey);
    restoreEnv("QUICKPROP_EMAIL_FROM", previousFrom);
  }
});
