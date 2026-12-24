function createMemoryCacheProvider({ maxEntries = 1000, now = () => Date.now() } = {}) {
  const store = new Map();

  function get(key) {
    const entry = store.get(key);
    if (!entry) {
      return null;
    }

    if (entry.expiresAt && now() >= entry.expiresAt) {
      store.delete(key);
      return null;
    }

    return entry;
  }

  function set(key, value, ttlMs) {
    const expiresAt = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
      ? now() + Number(ttlMs)
      : null;
    const entry = {
      value,
      expiresAt,
      storedAt: now(),
    };
    for (const [storedKey, stored] of store) {
      if (stored.expiresAt && now() >= stored.expiresAt) store.delete(storedKey);
    }
    store.delete(key);
    store.set(key, entry);
    while (store.size > Math.max(1, maxEntries)) store.delete(store.keys().next().value);
    return entry;
  }

  function deleteKey(key) {
    store.delete(key);
  }

  function clear() {
    store.clear();
  }

  function size() {
    return store.size;
  }

  return {
    clear,
    delete: deleteKey,
    get,
    set,
    size,
  };
}

module.exports = createMemoryCacheProvider;
