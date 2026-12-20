import { BudgetExceededError, ValidationError } from '@aifusion/kernel';

/**
 * Defines a governed, multi-step autonomous AI agent with tool calling,
 * max-step enforcement, approval pauses for risky tools, and full replay trace logs.
 */
export function defineAgent(config) {
  const {
    name,
    role = 'assistant',
    model = 'aifusion-mock-1',
    systemPrompt = 'You are a helpful, secure AI agent.',
    tools = [],
    maxSteps = 5,
    budget = { maxTokens: 8192, maxCostUsd: 0.5 }
  } = config || {};

  if (!name) throw new ValidationError('defineAgent requires a "name".');

  const toolMap = new Map(tools.map((t) => [t.name, t]));

  function parseToolDirective(content) {
    if (typeof content !== 'string') return null;
    const match = content.match(/TOOL_CALL:\s*(\{[\s\S]*\})/);
    if (!match) return null;
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed.name === 'string') {
        return { name: parsed.name, input: parsed.input ?? {} };
      }
    } catch {
      return null;
    }
    return null;
  }

  async function run(ctx, goal, options = {}) {
    const gateway = options.gateway || ctx?.resolve?.('ai.gateway');
    if (!gateway) {
      throw new ValidationError('Agent requires an AI gateway (via options.gateway or kernel aiPlugin).');
    }

    const approvedTools = new Set(options.approvedTools || []);
    const trace = [];
    const messages = [
      {
        role: 'system',
        content: `${systemPrompt}\nRole: ${role}\nAvailable tools: ${[...toolMap.keys()].join(', ') || 'none'}`
      },
      { role: 'user', content: String(goal) }
    ];

    let totalTokens = 0;
    let totalCostUsd = 0;

    for (let step = 1; step <= maxSteps; step += 1) {
      const response = await gateway.chat(ctx, { model, messages, budget });
      totalTokens += response.usage?.totalTokens || 0;
      totalCostUsd = Number((totalCostUsd + (response.usage?.estimatedCostUsd || 0)).toFixed(6));

      if (totalTokens > budget.maxTokens || totalCostUsd > budget.maxCostUsd) {
        throw new BudgetExceededError(`Agent "${name}" exceeded cumulative token/cost budget at step ${step}.`);
      }

      const directive = parseToolDirective(response.content);
      if (!directive) {
        trace.push({ step, type: 'final', content: response.content, usage: response.usage });
        ctx?.audit?.record({
          action: 'ai.agent.complete',
          outcome: 'success',
          resource: name,
          metadata: { steps: step, totalTokens, totalCostUsd }
        });
        return {
          status: 'completed',
          agent: name,
          output: response.content,
          steps: step,
          usage: { totalTokens, totalCostUsd },
          trace
        };
      }

      const tool = toolMap.get(directive.name);
      if (!tool) {
        trace.push({ step, type: 'tool_error', tool: directive.name, error: 'Unknown tool' });
        messages.push({ role: 'assistant', content: response.content });
        messages.push({ role: 'user', content: `Tool "${directive.name}" does not exist.` });
        continue;
      }

      if (tool.requiresApproval && !approvedTools.has(tool.name)) {
        trace.push({ step, type: 'approval_required', tool: tool.name, input: directive.input });
        ctx?.audit?.record({
          action: 'ai.agent.paused_for_approval',
          outcome: 'paused',
          resource: `${name}:${tool.name}`
        });
        return {
          status: 'awaiting_approval',
          agent: name,
          pendingTool: { name: tool.name, input: directive.input },
          steps: step,
          usage: { totalTokens, totalCostUsd },
          trace
        };
      }

      const toolOutput = await tool.run(ctx, directive.input, { approved: approvedTools.has(tool.name) });
      trace.push({ step, type: 'tool_call', tool: tool.name, input: directive.input, output: toolOutput });
      messages.push({ role: 'assistant', content: response.content });
      messages.push({ role: 'user', content: `TOOL_RESULT(${tool.name}): ${JSON.stringify(toolOutput)}` });
    }

    return {
      status: 'max_steps_reached',
      agent: name,
      output: trace[trace.length - 1]?.output ?? null,
      steps: maxSteps,
      usage: { totalTokens, totalCostUsd },
      trace
    };
  }

  return Object.freeze({ name, role, model, maxSteps, tools: [...toolMap.keys()], run });
}

/**
 * Multi-agent orchestrator that runs specialist agents sequentially (pipeline)
 * or in parallel and merges their results under a shared trace and audit log.
 */
export function createAgentTeam({ name = 'team', agents = [] } = {}) {
  const map = new Map(agents.map((a) => [a.name, a]));

  return {
    name,
    members: () => [...map.keys()],

    async runPipeline(ctx, initialGoal, agentOrder = [...map.keys()], options = {}) {
      let currentInput = initialGoal;
      const stages = [];

      for (const agentName of agentOrder) {
        const agent = map.get(agentName);
        if (!agent) throw new ValidationError(`Agent "${agentName}" not found in team "${name}".`);
        const res = await agent.run(ctx, currentInput, options);
        stages.push(res);
        if (res.status !== 'completed') {
          return { status: res.status, team: name, stages, finalOutput: res.output };
        }
        currentInput = typeof res.output === 'string' ? res.output : JSON.stringify(res.output);
      }

      return {
        status: 'completed',
        team: name,
        stages,
        finalOutput: currentInput
      };
    },

    async runParallel(ctx, goal, agentNames = [...map.keys()], options = {}) {
      const results = await Promise.all(
        agentNames.map((agentName) => {
          const agent = map.get(agentName);
          if (!agent) throw new ValidationError(`Agent "${agentName}" not found in team "${name}".`);
          return agent.run(ctx, goal, options);
        })
      );
      return {
        status: results.every((r) => r.status === 'completed') ? 'completed' : 'partial',
        team: name,
        results
      };
    }
  };
}
