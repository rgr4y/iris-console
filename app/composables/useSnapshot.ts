// A live list's last stored snapshot (GET <url>?cached=1), shown while the live
// read runs. Anything but a stored snapshot (204, refused, offline) is none.
export async function readSnapshot<T>(
  url: string,
  init: RequestInit,
): Promise<(T & { cached: true }) | undefined> {
  try {
    const response = await fetch(url + "?cached=1", {
      ...init,
      cache: "no-store",
    });
    return response.status === 200 ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

// Keys of items that are new or different in `next`, so only those fade in.
// The first load has nothing to compare with and marks nothing.
export function changedKeys<T>(
  previous: T[] | undefined,
  next: T[],
  key: (item: T) => string,
  value: (item: T) => unknown = (item) => item,
) {
  if (!previous) return new Set<string>();
  const before = new Map(
    previous.map((item) => [key(item), JSON.stringify(value(item))]),
  );
  return new Set(
    next
      .filter((item) => before.get(key(item)) !== JSON.stringify(value(item)))
      .map(key),
  );
}
