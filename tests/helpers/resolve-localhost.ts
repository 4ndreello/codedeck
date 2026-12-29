import dns from "node:dns";

// Browsers resolve every `*.localhost` name to loopback by themselves
// (RFC 6761), which is how the console's codedeck.localhost pages are
// reached. Not every system resolver does, so tests that fetch a console
// URL resolve those names to loopback the way a browser would.
const lookup = dns.lookup;
dns.lookup = function (this: unknown, hostname: string, ...rest: unknown[]) {
  if (typeof hostname !== "string" || !/\.localhost\.?$/i.test(hostname)) return (lookup as (...args: unknown[]) => unknown).call(this, hostname, ...rest);
  const options = rest[0];
  const family = typeof options === "number" ? options : (options as { family?: number } | undefined)?.family;
  return (lookup as (...args: unknown[]) => unknown).call(this, family === 6 ? "::1" : "127.0.0.1", ...rest);
} as typeof dns.lookup;
