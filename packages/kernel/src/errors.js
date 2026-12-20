import { redactValue } from '@aifusion/observability';

export class AifusionError extends Error {
  constructor(message, options = {}) {
    super(redactValue(String(message)));
    this.name = this.constructor.name;
    this.code = options.code || 'INTERNAL_ERROR';
    this.statusCode = options.statusCode || 500;
    this.hint = options.hint || null;
    this.traceId = options.traceId || null;
    this.details = options.details ? redactValue(options.details) : undefined;
    this.expose = options.expose ?? this.statusCode < 500;
    if (options.cause) {
      this.cause = options.cause;
    }
  }

  withTraceId(traceId) {
    if (!this.traceId && traceId) {
      this.traceId = traceId;
    }
    return this;
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.expose ? this.message : 'An unexpected internal error occurred.',
        hint: this.hint,
        traceId: this.traceId,
        ...(this.expose && this.details ? { details: this.details } : {})
      }
    };
  }
}

export class ValidationError extends AifusionError {
  constructor(message = 'Validation failed', details = undefined, options = {}) {
    super(message, {
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      hint: 'Check the request payload and parameters against the route schema.',
      details,
      expose: true,
      ...options
    });
  }
}

export class AuthenticationError extends AifusionError {
  constructor(message = 'Authentication required', options = {}) {
    super(message, {
      code: 'AUTHENTICATION_REQUIRED',
      statusCode: 401,
      hint: 'Provide a valid session cookie or bearer token.',
      expose: true,
      ...options
    });
  }
}

export class AuthorizationError extends AifusionError {
  constructor(message = 'Insufficient permissions', options = {}) {
    super(message, {
      code: 'FORBIDDEN',
      statusCode: 403,
      hint: 'Ensure the authenticated principal has the required permission and tenant scope.',
      expose: true,
      ...options
    });
  }
}

export class NotFoundError extends AifusionError {
  constructor(message = 'Resource not found', options = {}) {
    super(message, {
      code: 'NOT_FOUND',
      statusCode: 404,
      hint: 'Verify the resource identifier and tenant scope.',
      expose: true,
      ...options
    });
  }
}

export class ConflictError extends AifusionError {
  constructor(message = 'Resource conflict', options = {}) {
    super(message, {
      code: 'CONFLICT',
      statusCode: 409,
      expose: true,
      ...options
    });
  }
}

export class PayloadTooLargeError extends AifusionError {
  constructor(message = 'Request body exceeds maximum allowed size', options = {}) {
    super(message, {
      code: 'PAYLOAD_TOO_LARGE',
      statusCode: 413,
      hint: 'Reduce request payload size or configure a higher route body limit.',
      expose: true,
      ...options
    });
  }
}

export class RateLimitError extends AifusionError {
  constructor(message = 'Too many requests', options = {}) {
    super(message, {
      code: 'RATE_LIMITED',
      statusCode: 429,
      hint: 'Retry after the rate-limit window resets.',
      expose: true,
      ...options
    });
  }
}

export class TimeoutError extends AifusionError {
  constructor(message = 'Request timed out', options = {}) {
    super(message, {
      code: 'REQUEST_TIMEOUT',
      statusCode: 504,
      hint: 'The operation exceeded the configured timeout budget.',
      expose: true,
      ...options
    });
  }
}

export class BudgetExceededError extends AifusionError {
  constructor(message = 'AI or resource budget exceeded', options = {}) {
    super(message, {
      code: 'BUDGET_EXCEEDED',
      statusCode: 402,
      hint: 'Increase the configured budget ceiling or reduce prompt/token usage.',
      expose: true,
      ...options
    });
  }
}

export class QueryBudgetError extends AifusionError {
  constructor(message = 'Query budget exceeded (possible N+1 query)', options = {}) {
    super(message, {
      code: 'QUERY_BUDGET_EXCEEDED',
      statusCode: 500,
      hint: 'Use repository eager loading (.with(...)) to batch relation queries.',
      expose: false,
      ...options
    });
  }
}

export class ConfigError extends AifusionError {
  constructor(message = 'Invalid application configuration', details = undefined, options = {}) {
    super(message, {
      code: 'CONFIG_ERROR',
      statusCode: 500,
      hint: 'Review required environment variables and production security flags.',
      details,
      expose: true,
      ...options
    });
  }
}

export function normalizeError(err, traceId = null) {
  if (err instanceof AifusionError) {
    return err.withTraceId(traceId);
  }
  if (err && err.name === 'ZodError' && Array.isArray(err.issues)) {
    return new ValidationError(
      'Input validation failed',
      err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
        code: issue.code
      })),
      { traceId }
    );
  }
  return new AifusionError(err?.message || 'Internal Server Error', {
    code: 'INTERNAL_ERROR',
    statusCode: 500,
    traceId,
    expose: false,
    cause: err
  });
}
