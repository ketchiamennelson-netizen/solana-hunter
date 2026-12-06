import 'dotenv/config';
import { z } from 'zod';

const optional = z.string().optional().transform((v) => (v && v.trim() !== '' ? v.trim() : undefined));

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  LOG_LEVEL: z.string().default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  TELEGRAM_BOT_TOKEN: optional,
  TELEGRAM_ALLOWED_USER_ID: optional,
  TELEGRAM_ALERT_CHAT_ID: optional,
  HELIUS_API_KEY: optional,
  SOLANA_RPC_URL: z.string().default('https://api.mainnet-beta.solana.com'),
  BIRDEYE_API_KEY: optional,
  X_BEARER_TOKEN: optional,
  ANTHROPIC_API_KEY: optional,
  LLM_MODEL: z.string().default('claude-opus-5-5'),
  DASHBOARD_PORT: z.coerce.number().default(8080),
  DASHBOARD_TOKEN: optional,
  DISCOVERY_INTERVAL_SEC: z.coerce.number().default(60),
  MONITOR_INTERVAL_SEC: z.coerce.number().default(300),
  NARRATIVE_INTERVAL_MIN: z.coerce.number().default(15),
  MAX_CANDIDATES_PER_SWEEP: z.coerce.number().default(40),
});

export const env = schema.parse(process.env);

export const rpcUrl = env.HELIUS_API_KEY
  ? `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`
  : env.SOLANA_RPC_URL;

/** Which optional capabilities are configured. Used to mark data as UNAVAILABLE instead of faking it. */
export const capabilities = {
  telegram: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_ALLOWED_USER_ID),
  helius: !!env.HELIUS_API_KEY,
  birdeye: !!env.BIRDEYE_API_KEY,
  x: !!env.X_BEARER_TOKEN,
  llm: !!env.ANTHROPIC_API_KEY,
};
