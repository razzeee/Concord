export function omitUndefined<const T extends Record<string, unknown>>(
  value: T,
) {
  const fields = {};
  for (const key of Object.getOwnPropertyNames(value)) {
    const entry = value[key];
    if (entry !== undefined) {
      Object.defineProperty(fields, key, {
        value: entry,
        enumerable: Object.prototype.propertyIsEnumerable.call(value, key),
        configurable: true,
        writable: true,
      });
    }
  }
  return fields as {
    [
      K in keyof T as undefined extends T[K]
        ? never
        : Extract<K, string | number>
    ]: T[K];
  } & {
    [
      K in keyof T as undefined extends T[K]
        ? Extract<K, string | number>
        : never
    ]?: Exclude<T[K], undefined>;
  };
}
