import { AuthorizationError, ValidationError } from '@aifusion/kernel';

/**
 * Defines a typed, permissioned, sandboxed AI tool with explicit input/output schemas.
 */
export function defineTool(config) {
  const {
    name,
    description = '',
    inputSchema,
    outputSchema = null,
    requiredPermission = null,
    requiresApproval = false,
    execute
  } = config;

  if (!name || typeof execute !== 'function' || !inputSchema) {
    throw new ValidationError('defineTool requires name, inputSchema, and execute function.');
  }

  return Object.freeze({
    name,
    description,
    inputSchema,
    outputSchema,
    requiredPermission,
    requiresApproval,

    async run(ctx, rawInput, options = {}) {
      if (requiredPermission && ctx?.auth) {
        await ctx.auth.require(requiredPermission);
      }

      if (requiresApproval && !options.approved) {
        ctx?.audit?.record({
          action: 'ai.tool_approval_required',
          outcome: 'blocked',
          resource: name
        });
        throw new AuthorizationError(`Tool "${name}" requires explicit human approval before execution.`, {
          code: 'APPROVAL_REQUIRED',
          details: { tool: name }
        });
      }

      const input = inputSchema.parse(rawInput);
      const rawOutput = await execute(ctx, input);
      const output = outputSchema ? outputSchema.parse(rawOutput) : rawOutput;

      ctx?.audit?.record({
        action: 'ai.tool_call',
        outcome: 'success',
        resource: name,
        metadata: { approved: Boolean(options.approved) }
      });

      return output;
    }
  });
}
