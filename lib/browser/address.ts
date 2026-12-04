/**
 * What kind of address a host is, for the chat browser's URL policy: an
 * IPv4 or IPv6 literal by its range, a name by its shape (before DNS), an
 * address DNS gave back. Pure.
 *
 * Hosts reach here as the WHATWG URL parser leaves them: lowercased,
 * punycoded, IPv4 in dotted decimal (it already turned "2130706433",
 * "0x7f.1" and "0177.0.0.1" into 127.0.0.1), IPv6 in brackets.
 */

export type AddressKind =
  /** 127/8, ::1, localhost */
  | "loopback"
  /** RFC 1918, CGNAT (100.64/10, Tailscale), IPv6 ULA, intranet names */
  | "private"
  /** 169.254/16, fe80::/10 */
  | "linklocal"
  /** Cloud metadata services, by address or name */
  | "metadata"
  /** This-network, documentation, benchmark, multicast, reserved, Teredo */
  | "reserved"
  | "public";

const METADATA_V4 = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "192.0.0.192",
]);

const METADATA_NAMES = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
  "metadata.azure.internal",
]);

const PRIVATE_SUFFIXES = [
  ".local",
  ".lan",
  ".internal",
  ".intranet",
  ".home",
  ".home.arpa",
  ".corp",
  ".localdomain",
  ".private",
];

/** "a.b.c.d" in plain dotted decimal, else null */
export function parseIPv4(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    if (p.length > 1 && p.startsWith("0")) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

export function classifyIPv4(b: readonly number[]): AddressKind {
  const [a, c] = [b[0], b[1]];
  const dotted = b.join(".");
  if (METADATA_V4.has(dotted)) return "metadata";
  if (a === 127) return "loopback";
  if (a === 0) return "reserved";
  if (a === 10) return "private";
  if (a === 172 && c >= 16 && c <= 31) return "private";
  if (a === 192 && c === 168) return "private";
  if (a === 100 && c >= 64 && c <= 127) return "private";
  if (a === 169 && c === 254) return "linklocal";
  if (a === 192 && c === 0 && b[2] === 0) return "reserved";
  if (a === 192 && c === 0 && b[2] === 2) return "reserved";
  if (a === 198 && (c === 18 || c === 19)) return "reserved";
  if (a === 198 && c === 51 && b[2] === 100) return "reserved";
  if (a === 203 && c === 0 && b[2] === 113) return "reserved";
  if (a >= 224) return "reserved";
  return "public";
}

/** An IPv6 address as eight 16-bit groups, else null (no zone ids) */
export function parseIPv6(input: string): number[] | null {
  let text = input;
  if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1);
  if (!text || text.includes("%") || !/^[0-9a-f:.]+$/i.test(text)) return null;
  // A dotted IPv4 tail becomes two groups
  const lastColon = text.lastIndexOf(":");
  if (text.includes(".")) {
    const v4 = parseIPv4(text.slice(lastColon + 1));
    if (!v4) return null;
    text =
      text.slice(0, lastColon + 1) +
      ((v4[0] << 8) | v4[1]).toString(16) +
      ":" +
      ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const read = (s: string) => (s === "" ? [] : s.split(":"));
  const head = read(halves[0]);
  const tail = halves.length === 2 ? read(halves[1]) : [];
  const groups = [...head, ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  if (halves.length === 1 && groups.length !== 8) return null;
  if (halves.length === 2 && groups.length > 7) return null;
  const fill = 8 - groups.length;
  const out = [
    ...head.map((g) => parseInt(g, 16)),
    ...Array<number>(halves.length === 2 ? fill : 0).fill(0),
    ...tail.map((g) => parseInt(g, 16)),
  ];
  return out.length === 8 ? out : null;
}

const v4From = (hi: number, lo: number) => [
  hi >> 8,
  hi & 0xff,
  lo >> 8,
  lo & 0xff,
];

export function classifyIPv6(g: readonly number[]): AddressKind {
  const zeroTo = (n: number) => g.slice(0, n).every((x) => x === 0);
  // ::1 and ::
  if (zeroTo(7) && g[7] === 1) return "loopback";
  if (zeroTo(8)) return "reserved";
  // ::ffff:a.b.c.d, an IPv4 address in IPv6 clothing
  if (zeroTo(5) && g[5] === 0xffff) return classifyIPv4(v4From(g[6], g[7]));
  // ::a.b.c.d (deprecated) and ::ffff:0:a.b.c.d
  if (zeroTo(6)) return "reserved";
  if (zeroTo(4) && g[4] === 0xffff && g[5] === 0) return "reserved";
  // NAT64 well-known prefix 64:ff9b::/96: the IPv4 address it reaches
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0))
    return classifyIPv4(v4From(g[6], g[7]));
  // 64:ff9b:1::/48, local-use NAT64
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return "private";
  // 6to4 2002::/16: the IPv4 address it carries
  if (g[0] === 0x2002) return classifyIPv4(v4From(g[1], g[2]));
  // Teredo 2001::/32 and documentation 2001:db8::/32
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return "reserved";
  // Discard-only 100::/64
  if (g[0] === 0x100 && g.slice(1, 4).every((x) => x === 0)) return "reserved";
  // AWS's IPv6 metadata address fd00:ec2::254
  if (
    g[0] === 0xfd00 &&
    g[1] === 0xec2 &&
    g.slice(2, 7).every((x) => x === 0) &&
    g[7] === 0x254
  )
    return "metadata";
  if ((g[0] & 0xfe00) === 0xfc00) return "private";
  if ((g[0] & 0xffc0) === 0xfe80) return "linklocal";
  // Site-local, deprecated
  if ((g[0] & 0xffc0) === 0xfec0) return "private";
  if ((g[0] & 0xff00) === 0xff00) return "reserved";
  return "public";
}

/** An address DNS gave back (no brackets), or a literal; null if neither */
export function classifyIp(text: string): AddressKind | null {
  const v4 = parseIPv4(text);
  if (v4) return classifyIPv4(v4);
  const v6 = parseIPv6(text);
  if (v6) return classifyIPv6(v6);
  return null;
}

/** The host is an IP literal (IPv6 with or without brackets) */
export const isIpLiteral = (host: string): boolean => classifyIp(host) !== null;

/**
 * A host as the URL parser left it, before any DNS: a literal by its
 * range, a name by its shape. "public" for a name means only that DNS
 * decides what it reaches (lib/browser/policy.ts checkResolved)
 */
export function classifyHost(host: string): AddressKind {
  const h = host.toLowerCase().replace(/\.$/, "");
  const literal = classifyIp(h);
  if (literal) return literal;
  if (h === "localhost" || h.endsWith(".localhost")) return "loopback";
  if (METADATA_NAMES.has(h)) return "metadata";
  if (!h.includes(".")) return "private";
  if (PRIVATE_SUFFIXES.some((s) => h.endsWith(s))) return "private";
  return "public";
}
