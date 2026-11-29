// jsdom implements neither API - Mantine's ScrollArea/Select (color-scheme/media-query hooks and
// dropdown positioning) call both unconditionally on mount, so any component test that renders
// something inside MantineProvider needs these polyfills, not just tests that exercise theming or
// scrolling directly.
// jsdom doesn't implement it either - Mantine's Select/Combobox calls it on its highlighted
// option on a timer regardless of whether a test ever opens the dropdown.
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {});

globalThis.ResizeObserver =
  globalThis.ResizeObserver ||
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

// Node 25+ defines its own global `localStorage` (undefined unless started with --localstorage-file),
// which shadows jsdom's - LanguageProvider reads localStorage on mount. An in-memory Storage when the
// global one is not usable.
if (!globalThis.localStorage || typeof globalThis.localStorage.getItem !== "function") {
  const store = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => (store.has(k) ? (store.get(k) as string) : null),
    key: (i: number) => [...store.keys()][i] ?? null,
    removeItem: (k: string) => void store.delete(k),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: memoryStorage });
  if (typeof window !== "undefined" && window !== globalThis) Object.defineProperty(window, "localStorage", { configurable: true, value: memoryStorage });
}
