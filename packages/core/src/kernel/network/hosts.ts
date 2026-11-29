/**
 * hosts.ts: name resolution the way a Linux machine with this box would do it,
 * for transports that carry an outside client's connections (a browser engine
 * in the page, a relay) and must decide per connection whether it is for the
 * box's own servers or for the real network.
 *
 * - `localhost`, `*.localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0` and `::` are
 *   loopback: they mean this box, never the outside world.
 * - Any other name is looked up in the box's `/etc/hosts`, standard format
 *   (comments, several names per line, IPv4 and IPv6). A name mapped to a
 *   loopback address is loopback too; a name mapped to another address goes
 *   to that address.
 * - Everything else is left for real DNS.
 *
 * Callers pass the file's text each time rather than a parsed copy, so an
 * edit to /etc/hosts takes effect on the next connection.
 */

/** Parse /etc/hosts text: each name (lowercased) to its addresses, in file order. */
export function parseHosts(text: string): Map<string, string[]> {
	const hosts = new Map<string, string[]>();
	for (const raw of text.split(/\r?\n/)) {
		const hash = raw.indexOf('#');
		const line = (hash === -1 ? raw : raw.slice(0, hash)).trim();
		if (!line) continue;
		const [address, ...names] = line.split(/\s+/);
		if (!names.length || !isIpAddress(address)) continue;
		for (const name of names) {
			const key = normalizeHostname(name);
			const list = hosts.get(key);
			if (list) list.push(address);
			else hosts.set(key, [address]);
		}
	}
	return hosts;
}

/** Lowercase, without IPv6 brackets or a trailing root dot. */
export function normalizeHostname(host: string): string {
	let h = host.trim().toLowerCase();
	if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
	if (h.endsWith('.') && h.length > 1) h = h.slice(0, -1);
	return h;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function ipv4Octets(address: string): number[] | null {
	const m = IPV4.exec(address);
	if (!m) return null;
	const octets = m.slice(1).map(Number);
	return octets.every((n) => n <= 255) ? octets : null;
}

/** Expand an IPv6 address to its eight 16-bit groups (null if it isn't one). */
function ipv6Groups(address: string): number[] | null {
	let a = address;
	const zone = a.indexOf('%');
	if (zone !== -1) a = a.slice(0, zone);
	if (!a.includes(':')) return null;
	// An embedded IPv4 tail (::ffff:127.0.0.1) becomes two groups.
	const lastColon = a.lastIndexOf(':');
	const tail = ipv4Octets(a.slice(lastColon + 1));
	if (tail) a = `${a.slice(0, lastColon + 1)}${((tail[0] << 8) | tail[1]).toString(16)}:${((tail[2] << 8) | tail[3]).toString(16)}`;
	const halves = a.split('::');
	if (halves.length > 2) return null;
	const parse = (s: string) => (s ? s.split(':') : []);
	const head = parse(halves[0]);
	const rest = halves.length === 2 ? parse(halves[1]) : [];
	const missing = 8 - head.length - rest.length;
	if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
	const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest];
	const out: number[] = [];
	for (const g of groups) {
		if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
		out.push(parseInt(g, 16));
	}
	return out;
}

/** True for an IPv4 or IPv6 literal (brackets allowed). */
export function isIpAddress(address: string): boolean {
	const a = normalizeHostname(address);
	return ipv4Octets(a) !== null || ipv6Groups(a) !== null;
}

/**
 * True for an address that means "this machine": 127.0.0.0/8, ::1, and the
 * unspecified addresses 0.0.0.0 and ::, which Linux connects to locally.
 * IPv4-mapped forms (::ffff:127.0.0.1) count too.
 */
export function isLoopbackAddress(address: string): boolean {
	const a = normalizeHostname(address);
	const v4 = ipv4Octets(a);
	if (v4) return v4[0] === 127 || v4.every((o) => o === 0);
	const v6 = ipv6Groups(a);
	if (!v6) return false;
	const zeros = (n: number) => v6.slice(0, n).every((g) => g === 0);
	if (zeros(7) && (v6[7] === 1 || v6[7] === 0)) return true; // ::1, ::
	if (zeros(5) && v6[5] === 0xffff) return (v6[6] >> 8) === 127 || (v6[6] === 0 && v6[7] === 0); // ::ffff:127.x, ::ffff:0.0.0.0
	return false;
}

export type HostResolution =
	/** The box itself: connect to its port registry, never to the network. */
	| { kind: 'loopback'; address: string }
	/** /etc/hosts maps the name to this (non-loopback) address, or it already was one. */
	| { kind: 'address'; address: string }
	/** Not a literal and not in /etc/hosts: real DNS decides. */
	| { kind: 'name'; name: string };

/**
 * Resolve `host` (a name or an IP literal, brackets allowed) against the box:
 * loopback, an address from /etc/hosts, or a name left for real DNS.
 * `hostsText` is the current /etc/hosts (null or omitted when there is none).
 */
export function resolveHost(host: string, hostsText?: string | null): HostResolution {
	const name = normalizeHostname(host);
	if (isIpAddress(name)) {
		return isLoopbackAddress(name) ? { kind: 'loopback', address: name } : { kind: 'address', address: name };
	}
	if (name === 'localhost' || name.endsWith('.localhost')) return { kind: 'loopback', address: '127.0.0.1' };
	const address = hostsText ? parseHosts(hostsText).get(name)?.[0] : undefined;
	if (!address) return { kind: 'name', name };
	return isLoopbackAddress(address) ? { kind: 'loopback', address } : { kind: 'address', address };
}
