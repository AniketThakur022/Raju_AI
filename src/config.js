// Configuration from environment variables (see .env.example).

import { DEFAULT_MODEL } from './brain/claude.js';

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function loadConfig(env = process.env) {
  const timezone = env.RAJU_TIMEZONE || 'Asia/Kolkata';
  if (!isValidTimeZone(timezone)) throw new Error(`RAJU_TIMEZONE is not a valid IANA time zone: ${timezone}`);
  const hasClaudeKey = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
  return {
    port: Number(env.PORT) || 3000,
    host: env.HOST || '0.0.0.0',
    databasePath: env.DATABASE_PATH || './data/raju.db',
    defaultTimezone: timezone,
    useClaude: env.RAJU_USE_CLAUDE ? env.RAJU_USE_CLAUDE === 'true' : hasClaudeKey,
    claudeModel: env.RAJU_CLAUDE_MODEL || DEFAULT_MODEL,
    vapidSubject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
    vapidSubjectIsDefault: !env.VAPID_SUBJECT,
    vapidPublicKey: env.VAPID_PUBLIC_KEY || null,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY || null,
    httpsProxy: env.PUSH_HTTPS_PROXY || null,
    schedulerIntervalMs: Number(env.RAJU_SCHEDULER_MS) || 20_000,
    trustProxy: env.TRUST_PROXY === 'true',
  };
}
