/** A user name and password for the site under test, and the one origin they may be sent to. */
export type Login = { username: string; password: string; origin: string };

/** What the browser does with an address: a % that begins no code stays as it is. */
const decoded = (s: string) => s.replace(/(?:%[0-9a-f]{2})+/gi, (codes) => { try { return decodeURIComponent(codes); } catch { return codes; } });

/** Takes the user name and password out of `<name>=<url>` or a bare address. All the rest of squint only gets to see the address without them. */
export function takeLogin(given: string): { address: string; login?: Login } {
  const at = given.search(/https?:\/\//), url = at < 0 ? null : URL.parse(given.slice(at));
  if (!url || !(url.username || url.password)) return { address: given };
  const login = { username: decoded(url.username), password: decoded(url.password), origin: url.origin };
  url.username = url.password = "";
  return { address: given.slice(0, at) + url.href, login };
}

/** For an argument that is shown because it could not be read. */
export const masked = (given: string): string => given.replace(/[^/=\s]*:.*@/s, "…@");

/** Reads the JSON of an earlier version, which kept the password in the address and in messages that name the address. */
export function readClean<T>(json: string): T {
  const url: unknown = JSON.parse(json)?.url;
  const own = typeof url === "string" ? url.match(/^https?:\/\/([^/?#]*@)/)?.[1] : undefined;
  return JSON.parse(json, (_, v) => (typeof v !== "string" ? v : (own ? v.replaceAll(own, "") : v).replace(/(https?:\/\/)[^\s/?#"\\<>]*@/g, "$1")));
}
