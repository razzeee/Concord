export function currentKey(key: string) {
  return key.replace(/^(\[")?concord(?=[:.])/, "$1werkli");
}

export function legacyKey(key: string) {
  return key.replace(/^(\[")?werkli(?=[:.])/, "$1concord");
}

export function sessionKey(key: string) {
  const legacy = legacyKey(key);
  return sessionStorage.getItem(key) === null &&
    sessionStorage.getItem(legacy) !== null
    ? legacy
    : key;
}
