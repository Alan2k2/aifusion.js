import { AuthorizationError } from '@aifusion/kernel';

const DEFAULT_THREAT_RULES = [
  { id: 'SQLI_UNION', pattern: /\bunion\s+(all\s+)?select\b/i },
  { id: 'SQLI_TAUTOLOGY', pattern: /['"`]\s*or\s+['"`]?1['"`]?\s*=\s*['"`]?1/i },
  { id: 'XSS_SCRIPT_TAG', pattern: /<\s*script\b/i },
  { id: 'XSS_JS_URI', pattern: /\bjavascript\s*:/i },
  { id: 'PATH_TRAVERSAL', pattern: /(\.\.[\\/]|%2e%2e[%2f%5c])/i }
];

function scanValue(val, rules, depth = 0) {
  if (depth > 8 || val === null || val === undefined) return null;
  if (typeof val === 'string') {
    for (const rule of rules) {
      if (rule.pattern.test(val)) return rule.id;
    }
    return null;
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      const hit = scanValue(item, rules, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof val === 'object') {
    for (const v of Object.values(val)) {
      const hit = scanValue(v, rules, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Request Threat Shield inspecting query, params, and body for SQLi, XSS, and path traversal.
 */
export function createThreatShield(options = {}) {
  const rules = [...DEFAULT_THREAT_RULES, ...(options.extraRules || [])];

  return function inspectRequest(req) {
    const targets = [
      { source: 'query', data: req.query },
      { source: 'params', data: req.params },
      { source: 'body', data: req.body }
    ];

    for (const { source, data } of targets) {
      const ruleId = scanValue(data, rules);
      if (ruleId) {
        req.audit?.record({
          action: 'security.threat_blocked',
          outcome: 'blocked',
          resource: req.url,
          metadata: { ruleId, source }
        });
        throw new AuthorizationError(`Malicious payload detected and blocked (${ruleId}).`, {
          code: 'THREAT_DETECTED',
          details: { ruleId, source }
        });
      }
    }
  };
}
