import { ValidationError } from '@aifusion/kernel';

/**
 * Defines a versioned, schema-validated, testable AI prompt template.
 */
export function definePrompt({ id, version = '1.0.0', system = '', template, variablesSchema = null }) {
  if (!id || !template) {
    throw new ValidationError('definePrompt requires "id" and "template".');
  }

  function render(rawVariables = {}) {
    const vars = variablesSchema ? variablesSchema.parse(rawVariables) : rawVariables;
    const interpolate = (str) =>
      String(str).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => {
        if (!(key in vars)) {
          throw new ValidationError(`Missing prompt variable "{{${key}}}" in prompt "${id}@${version}".`);
        }
        return String(vars[key]);
      });

    const messages = [];
    if (system) {
      messages.push({ role: 'system', content: interpolate(system) });
    }
    messages.push({ role: 'user', content: interpolate(template) });

    return {
      id,
      version,
      messages
    };
  }

  return Object.freeze({ id, version, render });
}

/**
 * Replays a versioned prompt against fixed test fixtures for regression evaluation.
 */
export async function evaluatePrompt({ gateway, model = 'aifusion-mock-1', prompt, fixtures = [] }) {
  const results = [];
  let passed = 0;

  for (const fixture of fixtures) {
    const rendered = prompt.render(fixture.variables || {});
    const res = await gateway.chat({}, { model, messages: rendered.messages });
    const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);

    let ok = true;
    const reasons = [];

    if (fixture.expectContains && !text.includes(fixture.expectContains)) {
      ok = false;
      reasons.push(`Expected output to contain "${fixture.expectContains}"`);
    }
    if (fixture.expectMatch && !fixture.expectMatch.test(text)) {
      ok = false;
      reasons.push(`Expected output to match ${fixture.expectMatch}`);
    }

    if (ok) passed += 1;
    results.push({
      name: fixture.name || rendered.id,
      prompt: `${rendered.id}@${rendered.version}`,
      passed: ok,
      reasons,
      output: text
    });
  }

  return {
    prompt: `${prompt.id}@${prompt.version}`,
    total: fixtures.length,
    passed,
    failed: fixtures.length - passed,
    allPassed: passed === fixtures.length,
    results
  };
}
