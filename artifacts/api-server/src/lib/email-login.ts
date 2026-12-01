import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export const EMAIL_LOGIN_CODE_TTL_MS = 10 * 60_000;
export const EMAIL_LOGIN_SEND_COOLDOWN_MS = 60_000;
export const EMAIL_LOGIN_SEND_WINDOW_MS = 10 * 60_000;
export const EMAIL_LOGIN_SEND_WINDOW_MAX = 3;
export const EMAIL_LOGIN_CODE_MAX_ATTEMPTS = 5;
export const EMAIL_LOGIN_RETRY_AFTER_SECONDS = EMAIL_LOGIN_SEND_COOLDOWN_MS / 1_000;

export interface EmailLoginSendAttempt {
  attemptedAt: Date;
}

export type EmailLoginSendLimit =
  | { allowed: true; retryAfterSeconds: number }
  | { allowed: false; retryAfterSeconds: number };

export function createEmailLoginCode(): string {
  return randomInt(0, 100_000_000).toString().padStart(8, "0");
}

export function hashEmailLoginCode(code: string, userId: number, pepper: string): string {
  return createHmac("sha256", pepper)
    .update(`email_login:${userId}:${code}`, "utf8")
    .digest("hex");
}

export function matchesEmailLoginCode(
  code: string,
  userId: number,
  pepper: string,
  storedHash: string,
): boolean {
  const expectedHash = Buffer.from(hashEmailLoginCode(code, userId, pepper), "hex");
  const actualHash = Buffer.from(storedHash, "hex");
  return expectedHash.length === actualHash.length
    && expectedHash.length > 0
    && timingSafeEqual(expectedHash, actualHash);
}

function secondsUntil(timestamp: number, now: number): number {
  return Math.max(1, Math.ceil((timestamp - now) / 1_000));
}

export function evaluateEmailLoginSendLimit(
  attempts: readonly EmailLoginSendAttempt[],
  now = Date.now(),
): EmailLoginSendLimit {
  const windowStart = now - EMAIL_LOGIN_SEND_WINDOW_MS;
  const recentAttempts = attempts
    .map((attempt) => attempt.attemptedAt.getTime())
    .filter((timestamp) => timestamp > windowStart && timestamp <= now)
    .sort((a, b) => a - b);

  const latestAttempt = recentAttempts.at(-1);
  const cooldownRemaining = latestAttempt === undefined
    ? 0
    : latestAttempt + EMAIL_LOGIN_SEND_COOLDOWN_MS - now;
  const windowRemaining = recentAttempts.length < EMAIL_LOGIN_SEND_WINDOW_MAX
    ? 0
    : recentAttempts[0] + EMAIL_LOGIN_SEND_WINDOW_MS - now;
  const remaining = Math.max(cooldownRemaining, windowRemaining);

  return remaining > 0
    ? { allowed: false, retryAfterSeconds: secondsUntil(now + remaining, now) }
    : { allowed: true, retryAfterSeconds: EMAIL_LOGIN_RETRY_AFTER_SECONDS };
}

export function isEligibleEmailLoginAccount(account: {
  role: string;
  status: string;
}): boolean {
  if (account.status === "active") {
    return ["agent", "senior_agent", "principal", "admin"].includes(account.role);
  }
  return account.status === "invited"
    && ["agent", "senior_agent"].includes(account.role);
}
