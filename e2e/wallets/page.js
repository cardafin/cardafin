// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The half of a stand-in wallet that lives in the page: window.cardano.<key>.
//
// Playwright runs this function in every page before the page's own scripts
// (context.addInitScript), which is when a real wallet's content script runs.
// It must be self-contained: it is sent to the page as source text.
//
// Every call goes to the Node half over `config.binding` and comes back as
// { ok, value } or { ok: false, error: { kind, code, info, maxSize } }. The
// error is rebuilt here as the kind of object the real wallet throws: an
// Error subclass that carries `code` and `info` (both Lace and Eternl do
// that; neither throws the bare { code, info } object CIP-30 describes).

/* eslint-disable no-undef */
export function pageScript(config) {
  if (window.top !== window) return;
  const send = (method, args = []) => window[config.binding](method, args);

  // The wallet's error classes, by kind. `name` is what `error.name` reads.
  const classes = {};
  for (const [kind, spec] of Object.entries(config.errors ?? {})) {
    const Class = class extends Error {
      constructor(error) {
        super(kind === 'paginate' ? (spec.message ?? '').replace('{maxSize}', String(error.maxSize)) || error.info : error.info);
        if (kind === 'paginate') {
          this.maxSize = error.maxSize;
          if (spec.info) this.info = error.info;
        } else {
          this.code = error.code;
          this.info = error.info;
        }
        if (spec.name) this.name = spec.name;
      }
    };
    Object.defineProperty(Class, 'name', { value: spec.className });
    classes[kind] = Class;
  }
  // CIP-30 itself describes bare { code, info } objects; a wallet that follows it to the letter throws those.
  const rebuilt = (error) => (config.plainErrors
    ? (error.kind === 'paginate' ? { maxSize: error.maxSize } : { code: error.code, info: error.info })
    : new (classes[error.kind] ?? classes.api)(error));

  let enabledHere = false;
  let pending = null;
  let cachedApi = null;

  const call = async (method, args) => {
    const answer = await send(method, args);
    if (answer.ok) return answer.value;
    // A wallet that answers a no with nothing, where CIP-30 says to throw (GeroWallet: null; Begin: {}).
    if (answer.error.kind === 'nothing') return null;
    throw rebuilt(answer.error);
  };

  // The API object, built from the lists the personality gives: plain
  // methods, and namespaces (experimental, cip95, cip104, …).
  const build = (spec) => {
    const out = {};
    for (const entry of spec) {
      if (typeof entry === 'string') out[entry] = (...args) => call(entry, args);
      else out[entry.namespace] = Object.fromEntries(entry.methods.map((m) => [m, (...args) => call(entry.as?.[m] ?? m, args)]));
    }
    return out;
  };


  const provider = {
    apiVersion: config.apiVersion,
    name: config.name,
    icon: config.icon,
    ...(config.supportedExtensions ? { supportedExtensions: config.supportedExtensions.map((cip) => ({ cip })) } : {}),

    isEnabled: async () => {
      // Lace: true only once enable() has succeeded on this page load.
      if (config.isEnabled === 'this-page') return enabledHere;
      return call('isEnabled', []);
    },

    enable: async (options) => {
      if (config.enable === 'ignores-options') {
        // Lace: whatever is passed is ignored; one request at a time; the same API object every time.
        pending ??= (async () => {
          try {
            await call('enable', []);
            enabledHere = true;
            return (cachedApi ??= build(config.api));
          } finally {
            pending = null;
          }
        })();
        return pending;
      }
      if (config.enable === 'plain') {
        // A wallet with no extensions to negotiate: whatever it is passed, the CIP-30 API.
        if ((await call('enable', [])) === null) return null;
        enabledHere = true;
        return build(config.api);
      }
      // Eternl: CIP-30 is added to the list it was handed (the caller's own array),
      // the person is asked, and only then is each extension looked up: one it has
      // no API for throws InternalError, after the yes.
      const list = options?.extensions ?? [];
      if (!list.some((e) => e.cip === 30)) list.unshift({ cip: 30 });
      await call('enable', [{ extensions: list.map((e) => ({ cip: e.cip })), userGesture: navigator.userActivation?.isActive ?? false }]);
      enabledHere = true;
      const api = {};
      for (const extension of list) {
        const spec = config.extensionApis[extension.cip];
        if (!spec) throw rebuilt({ kind: 'api', code: -2, info: `extension missing: ${JSON.stringify(extension)}` });
        Object.assign(api, build(spec));
      }
      return api;
    },
  };
  if (config.experimentalInitial) provider.experimental = { ...config.experimentalInitial };

  if (!Object.prototype.hasOwnProperty.call(window, 'cardano') || !window.cardano) {
    // Typhon (3.2.38) makes window.cardano itself a property that cannot be written or redefined; every other
    // wallet, and the page, must then add to the object that is there.
    if (config.lockedCardano) Object.defineProperty(window, 'cardano', { value: {}, writable: false, configurable: false });
    else window.cardano = {};
  }
  // Lace freezes its provider and leaves alone a name that is already taken; Eternl sets its own, plain.
  if (config.frozen) window.cardano[config.key] = window.cardano[config.key] || Object.freeze(provider);
  else window.cardano[config.key] = provider;
}
