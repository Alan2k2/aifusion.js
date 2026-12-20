function getNested(obj, keyPath) {
  return String(keyPath)
    .split('.')
    .reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), obj);
}

/**
 * Internationalization & localization engine with pluralization,
 * variable interpolation, fallback locales, and Intl currency/date formatting.
 */
export function createI18n({ defaultLocale = 'en', locales = {} } = {}) {
  const catalogs = new Map(Object.entries(locales));

  function negotiateLocale(acceptLanguageHeader = '') {
    if (!acceptLanguageHeader) return defaultLocale;
    const candidates = String(acceptLanguageHeader)
      .split(',')
      .map((part) => part.split(';')[0].trim().toLowerCase())
      .filter(Boolean);

    for (const lang of candidates) {
      if (catalogs.has(lang)) return lang;
      const base = lang.split('-')[0];
      if (catalogs.has(base)) return base;
    }
    return defaultLocale;
  }

  function translate(locale, key, vars = {}) {
    const active = catalogs.has(locale) ? locale : defaultLocale;
    let raw = getNested(catalogs.get(active), key);
    if (raw === undefined && active !== defaultLocale) {
      raw = getNested(catalogs.get(defaultLocale), key);
    }
    if (raw === undefined) return key;

    // Pluralization support: { zero, one, other }
    if (raw && typeof raw === 'object') {
      const count = Number(vars.count);
      if (count === 0 && 'zero' in raw) raw = raw.zero;
      else if (count === 1 && 'one' in raw) raw = raw.one;
      else raw = raw.other ?? Object.values(raw)[0] ?? key;
    }

    return String(raw).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k) =>
      k in vars ? String(vars[k]) : `{{${k}}}`
    );
  }

  function formatCurrency(locale, amount, currency = 'USD') {
    return new Intl.NumberFormat(locale || defaultLocale, { style: 'currency', currency }).format(amount);
  }

  function formatDate(locale, date, opts = { dateStyle: 'medium' }) {
    return new Intl.DateTimeFormat(locale || defaultLocale, opts).format(new Date(date));
  }

  return {
    defaultLocale,
    negotiateLocale,
    t: translate,
    formatCurrency,
    formatDate,
    addLocale(locale, dict) {
      catalogs.set(locale, dict);
    }
  };
}

export function i18nPlugin(options = {}) {
  const i18n = createI18n(options);
  return {
    name: '@aifusion/i18n',
    install(kernel) {
      kernel.container.value('i18n', i18n);
      kernel.extendContext((_k, overrides) => {
        const locale = i18n.negotiateLocale(overrides.locale || i18n.defaultLocale);
        return {
          locale,
          t: (key, vars) => i18n.t(locale, key, vars),
          i18n: {
            locale,
            t: (key, vars) => i18n.t(locale, key, vars),
            formatCurrency: (amt, cur) => i18n.formatCurrency(locale, amt, cur),
            formatDate: (d, opts) => i18n.formatDate(locale, d, opts)
          }
        };
      });
    }
  };
}
