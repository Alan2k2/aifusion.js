import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ValidationError } from '@aifusion/kernel';
import { createAIGateway, createMockProvider, definePrompt, evaluatePrompt } from '../src/index.js';

test('definePrompt validates variables and evaluatePrompt runs regression fixtures', async () => {
  const prompt = definePrompt({
    id: 'support.reply',
    version: '2.0.0',
    system: 'You are a helpful agent for {{company}}.',
    template: 'Answer question: {{question}}',
    variablesSchema: z.object({
      company: z.string().min(1),
      question: z.string().min(1)
    })
  });

  const rendered = prompt.render({ company: 'aifusion', question: 'What is fuse?' });
  assert.equal(rendered.version, '2.0.0');
  assert.equal(rendered.messages.length, 2);
  assert.match(rendered.messages[0].content, /aifusion/);

  // Missing variable rejected
  assert.throws(() => prompt.render({ company: 'aifusion' }), /Required|Missing/);

  const gateway = createAIGateway({
    provider: createMockProvider(),
    allowedModels: ['aifusion-mock-1']
  });

  const evalReport = await evaluatePrompt({
    gateway,
    prompt,
    fixtures: [
      {
        name: 'mentions fuse',
        variables: { company: 'aifusion', question: 'What is fuse?' },
        expectContains: 'What is fuse?'
      }
    ]
  });

  assert.equal(evalReport.allPassed, true);
  assert.equal(evalReport.passed, 1);

  assert.throws(() => definePrompt({ id: '' }), ValidationError);
});
