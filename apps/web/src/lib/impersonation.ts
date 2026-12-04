const RETURN_TO_KEY = "concord:impersonation-return-to";
const DEFAULT_RETURN_PATH = "/admin/users";

function isSafeInternalPath(path: string | null): path is string {
  return Boolean(path && path.startsWith("/") && !path.startsWith("//"));
}

export function saveImpersonationReturnPath(path: string) {
  try {
    if (isSafeInternalPath(path)) {
      window.sessionStorage.setItem(RETURN_TO_KEY, path);
    }
  } catch {
    return;
  }
}

export function consumeImpersonationReturnPath(): string {
  try {
    const saved = window.sessionStorage.getItem(RETURN_TO_KEY);
    window.sessionStorage.removeItem(RETURN_TO_KEY);
    if (isSafeInternalPath(saved)) {
      return saved;
    }
  } catch {
    return DEFAULT_RETURN_PATH;
  }
  return DEFAULT_RETURN_PATH;
}
