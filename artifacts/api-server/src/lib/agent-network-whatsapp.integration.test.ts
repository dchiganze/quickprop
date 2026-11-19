import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import app from "../app";

test("WhatsApp webhook verifies the challenge and validates raw-body signatures", async () => {
  const previousAppSecret = process.env.META_APP_SECRET;
  const previousVerifyToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  const appSecret = "local-test-app-secret";
  const verifyToken = "local-test-verify-token";
  process.env.META_APP_SECRET = appSecret;
  process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = verifyToken;

  const server = createServer(app);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/webhooks/whatsapp`;

    const verification = await fetch(
      `${baseUrl}?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=challenge-123`,
    );
    assert.equal(verification.status, 200);
    assert.equal(await verification.text(), "challenge-123");

    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const digest = createHmac("sha256", appSecret).update(Buffer.from(body)).digest("hex");
    const accepted = await fetch(baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${digest}` },
      body,
    });
    assert.equal(accepted.status, 200);

    const rejected = await fetch(baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${"0".repeat(64)}` },
      body,
    });
    assert.equal(rejected.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previousAppSecret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = previousAppSecret;
    if (previousVerifyToken === undefined) delete process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    else process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = previousVerifyToken;
  }
});
