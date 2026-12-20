import dns from "node:dns";

// Browsers resolve every `*.localhost` name to loopback by themselves
// (RFC 6761), which is how the console's codedeck.localhost pages are
// reached. Not every system resolver does, so tests that fetch a console
// URL resolve those names to 127.0.0.1 the way a browser would.
const lookup = dns.lookup;
dns.lookup = function (this: unknown, hostname: string, ...rest: unknown[]) {
  const name = typeof hostname === "string" && /\.localhost\.?$/i.test(hostname) ? "127.0.0.1" : hostname;
  return (lookup as (...args: unknown[]) => unknown).call(this, name, ...rest);
} as typeof dns.lookup;
