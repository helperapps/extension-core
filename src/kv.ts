/** A key-value store with chrome.storage.local's shape (and in-memory ones in tests). */
export interface KeyValueStore {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}
