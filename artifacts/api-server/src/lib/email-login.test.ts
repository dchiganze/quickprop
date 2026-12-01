import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createEmailLoginCode,
  EMAIL_LOGIN_CODE_MAX_ATTEMPTS,
  EMAIL_LOGIN_CODE_TTL_MS,
  EMAIL_LOGIN_SEND_COOLDOWN_MS,
  EMAIL_LOGIN_SEND_WINDOW_MS,
  evaluateEmailLoginSendLimit,
  hashEmailLoginCode,
  isEligibleEmailLoginAccount,
  matchesEmailLoginCode,
} from "./email-login";

test("email sign-in codes are eight digits with a ten-minute lifetime", () => {
  assert.match(createEmailLoginCode(), /^\d{8}$/);
  assert.equal(EMAIL_LOGIN_CODE_TTL_MS, 10 * 60_000);
  assert.equal(EMAIL_LOGIN_CODE_MAX_ATTEMPTS, 5);
});

test("email sign-in code hashes are scoped to the account and purpose", () => {
  const code = "00429017";
  const storedHash = hashEmailLoginCode(code, 42, "test-secret");

  assert.equal(matchesEmailLoginCode(code, 42, "test-secret", storedHash), true);
  assert.equal(matchesEmailLoginCode(code, 43, "test-secret", storedHash), false);
  assert.equal(matchesEmailLoginCode("00429018", 42, "test-secret", storedHash), false);
  assert.equal(matchesEmailLoginCode(code, 42, "wrong-secret", storedHash), false);
});

test("email sign-in sends are rate limited by cooldown and rolling window", () => {
  const now = 1_800_000_000_000;
  assert.deepEqual(
    evaluateEmailLoginSendLimit(
      [{ attemptedAt: new Date(now - EMAIL_LOGIN_SEND_COOLDOWN_MS + 1) }],
      now,
    ),
    { allowed: false, retryAfterSeconds: 1 },
  );

  const threeRecentAttempts = [
    { attemptedAt: new Date(now - 8 * 60_000) },
    { attemptedAt: new Date(now - 6 * 60_000) },
    { attemptedAt: new Date(now - 2 * 60_000) },
  ];
  assert.deepEqual(evaluateEmailLoginSendLimit(threeRecentAttempts, now), {
    allowed: false,
    retryAfterSeconds: 120,
  });
  assert.deepEqual(
    evaluateEmailLoginSendLimit(
      [{ attemptedAt: new Date(now - EMAIL_LOGIN_SEND_WINDOW_MS) }],
      now,
    ),
    { allowed: true, retryAfterSeconds: 60 },
  );
});

test("email sign-in only allows active or invited staff accounts", () => {
  assert.equal(isEligibleEmailLoginAccount({ role: "agent", status: "active" }), true);
  assert.equal(isEligibleEmailLoginAccount({ role: "senior_agent", status: "invited" }), true);
  assert.equal(isEligibleEmailLoginAccount({ role: "admin", status: "invited" }), false);
  assert.equal(isEligibleEmailLoginAccount({ role: "buyer", status: "active" }), false);
  assert.equal(isEligibleEmailLoginAccount({ role: "agent", status: "suspended" }), false);
});
