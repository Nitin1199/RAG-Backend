// Request paths as they may be logged: no query string, and no user ID.
export function redactPath(url: string): string {
  const [path = ""] = url.split("?");

  return path.replace(/(\/users\/)[^/]+/i, "$1:userId");
}
