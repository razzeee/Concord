export function browserForgejoUrl(url: string): string {
  return url.replace(
    "http://forgejo:3000",
    `http://${window.location.hostname || "localhost"}:3000`,
  );
}
