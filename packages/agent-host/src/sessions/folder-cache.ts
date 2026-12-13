export const FOLDER_CACHE_KEYS = 32

export function remember<K, V>(map: Map<K, V>, key: K, value: V, cap = FOLDER_CACHE_KEYS): void {
  map.delete(key)
  map.set(key, value)
  for (const oldest of map.keys()) {
    if (map.size <= cap) break
    map.delete(oldest)
  }
}
