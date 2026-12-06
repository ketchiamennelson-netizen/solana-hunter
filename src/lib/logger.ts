import pino from 'pino';
import { env } from '../config/env.js';

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: ['*.apiKey', '*.token', '*.authorization', '*.Authorization', 'headers.*', '*.password', 'config.headers'],
    censor: '[REDACTED]',
  },
  // Strip api keys that may appear in URLs inside error messages
  hooks: {
    logMethod(args, method) {
      const scrub = (v: unknown) => (typeof v === 'string' ? scrubSecrets(v) : v);
      method.apply(this, args.map(scrub) as Parameters<typeof method>);
    },
  },
});

export function scrubSecrets(s: string): string {
  return s
    .replace(/api-key=[^&\s"]+/gi, 'api-key=[REDACTED]')
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._%-]+/g, 'Bearer [REDACTED]');
}
