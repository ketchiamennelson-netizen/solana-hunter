import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { env, capabilities } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { recordProviderResult } from '../lib/health.js';

let client: Anthropic | null = null;
function getClient() {
  if (!capabilities.llm) return null;
  client ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 3, timeout: 120_000 });
  return client;
}

/**
 * Structured LLM call. Returns null (UNAVAILABLE) when no key is configured, the request fails,
 * or the model declines. Server-side refusal fallbacks are enabled so a safety-classifier decline
 * is retried on a fallback model automatically.
 */
export async function llmStructured<S extends z.ZodType>(opts: {
  system: string; prompt: string; schema: S; maxTokens?: number; effort?: 'low' | 'medium' | 'high';
}): Promise<z.infer<S> | null> {
  const c = getClient();
  if (!c) return null;
  const started = Date.now();
  try {
    const res = await c.beta.messages.parse({
      model: env.LLM_MODEL,
      max_tokens: opts.maxTokens ?? 16000,
      system: opts.system,
      messages: [{ role: 'user', content: opts.prompt }],
      output_config: { effort: opts.effort ?? 'medium', format: betaZodOutputFormat(opts.schema) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    recordProviderResult('anthropic', true, Date.now() - started);
    if (res.stop_reason === 'refusal') {
      logger.warn({ details: (res as any).stop_details }, 'LLM declined request');
      return null;
    }
    return (res.parsed_output as z.infer<S>) ?? null;
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) recordProviderResult('anthropic', false, 0, 'rate limited');
    else if (e instanceof Anthropic.APIError) recordProviderResult('anthropic', false, 0, `HTTP ${e.status}`);
    else recordProviderResult('anthropic', false, 0, (e as Error).message);
    logger.warn({ err: (e as Error).message }, 'LLM call failed');
    return null;
  }
}
