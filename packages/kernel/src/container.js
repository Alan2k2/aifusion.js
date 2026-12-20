import { AifusionError } from './errors.js';

export function createContainer() {
  const registry = new Map();
  const singletons = new Map();

  function register(token, factory, options = {}) {
    const { singleton = true } = options;
    registry.set(token, { factory, singleton });
    singletons.delete(token);
    return container;
  }

  function value(token, instance) {
    registry.set(token, { factory: () => instance, singleton: true });
    singletons.set(token, instance);
    return container;
  }

  function has(token) {
    return registry.has(token);
  }

  function resolve(token) {
    const entry = registry.get(token);
    if (!entry) {
      throw new AifusionError(`Dependency "${String(token)}" is not registered in the container.`, {
        code: 'DI_NOT_FOUND',
        statusCode: 500,
        hint: `Register "${String(token)}" via kernel.container.register(...) or kernel.container.value(...).`
      });
    }
    if (entry.singleton) {
      if (!singletons.has(token)) {
        singletons.set(token, entry.factory(container));
      }
      return singletons.get(token);
    }
    return entry.factory(container);
  }

  function keys() {
    return [...registry.keys()];
  }

  const container = { register, value, has, resolve, keys };
  return container;
}
