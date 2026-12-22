/** The browser's localStorage, in memory. `full` makes writes fail the way a full disk does. */
export function fakeStorage() {
  const m = new Map<string, string>();
  return {
    full: false,
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem(k: string, v: string) {
      if (this.full) throw new Error("QuotaExceededError");
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}
