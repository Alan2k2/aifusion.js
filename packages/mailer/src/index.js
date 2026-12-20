import crypto from 'node:crypto';
import { ValidationError } from '@aifusion/kernel';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Defines an XSS-safe HTML & text email template with variable interpolation.
 */
export function defineEmailTemplate({ name, subject, html, text = '' }) {
  if (!name || !subject || !html) {
    throw new ValidationError('defineEmailTemplate requires name, subject, and html.');
  }

  function interpolate(tpl, vars, escape = false) {
    return String(tpl).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k) => {
      const val = vars[k] ?? '';
      return escape ? escapeHtml(val) : String(val);
    });
  }

  return Object.freeze({
    name,
    render(vars = {}) {
      return {
        subject: interpolate(subject, vars, false),
        html: interpolate(html, vars, true),
        text: text ? interpolate(text, vars, false) : ''
      };
    }
  });
}

/**
 * Transactional mailer with pluggable transport and built-in dev/test preview outbox.
 */
export function createMailer(options = {}) {
  const { from = 'noreply@aifusion.dev', templates = [], transport = null, logger = null } = options;
  const templateMap = new Map(templates.map((t) => [t.name, t]));
  const outbox = [];

  function registerTemplate(tpl) {
    templateMap.set(tpl.name, tpl);
  }

  async function send({ to, subject, html, text = '', template = null, data = {} }) {
    if (!to) throw new ValidationError('mailer.send requires a "to" recipient.');

    let finalSubject = subject;
    let finalHtml = html;
    let finalText = text;

    if (template) {
      const tpl = typeof template === 'string' ? templateMap.get(template) : template;
      if (!tpl) throw new ValidationError(`Email template "${template}" is not registered.`);
      const rendered = tpl.render(data);
      finalSubject = finalSubject || rendered.subject;
      finalHtml = rendered.html;
      finalText = rendered.text;
    }

    const message = {
      id: crypto.randomUUID(),
      from,
      to,
      subject: finalSubject,
      html: finalHtml,
      text: finalText,
      sentAt: new Date().toISOString()
    };

    if (typeof transport === 'function') {
      await transport(message);
    }

    outbox.push(message);
    if (outbox.length > 500) outbox.shift();
    logger?.info('mailer.sent', { id: message.id, to, subject: finalSubject });
    return message;
  }

  return {
    registerTemplate,
    send,
    outbox: () => [...outbox],
    clearOutbox: () => {
      outbox.length = 0;
    }
  };
}

export function mailerPlugin(options = {}) {
  return {
    name: '@aifusion/mailer',
    install(kernel) {
      const mailer = createMailer({ ...options, logger: kernel.logger });
      kernel.container.value('mailer.client', mailer);
      kernel.extendContext(() => ({ mailer }));
    }
  };
}
