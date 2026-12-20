import dotenv from 'dotenv';
import { z } from 'zod';
import { ConfigError } from './errors.js';

const BaseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  HOST: z.string().default('127.0.0.1'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  SESSION_SECRET: z.string().optional(),
  SECURITY_MODE: z.enum(['standard', 'strict']).default('standard'),
  ALLOW_INSECURE_DEFAULTS: z.enum(['true', 'false']).optional()
});

/**
 * Validates and freezes environment configuration at startup.
 * Rejects missing secrets and unsafe flags in production by default.
 */
export function defineConfig(customSchema = null, options = {}) {
  const { loadDotenv = false, env = process.env } = options;

  if (loadDotenv) {
    dotenv.config();
  }

  const schema = customSchema ? BaseEnvSchema.merge(customSchema) : BaseEnvSchema;
  const parsed = schema.safeParse(env);

  if (!parsed.success) {
    throw new ConfigError(
      'Startup environment validation failed',
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
    );
  }

  const config = parsed.data;

  // Secure-by-default production guards
  if (config.NODE_ENV === 'production') {
    if (config.ALLOW_INSECURE_DEFAULTS === 'true') {
      throw new ConfigError('ALLOW_INSECURE_DEFAULTS=true is forbidden in production.');
    }
    if (!config.SESSION_SECRET || config.SESSION_SECRET.length < 32) {
      throw new ConfigError('SESSION_SECRET must be set and at least 32 characters in production.');
    }
  }

  return Object.freeze(config);
}
