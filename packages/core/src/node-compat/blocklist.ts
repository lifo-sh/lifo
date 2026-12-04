// node:net's IP helpers: isIP/isIPv4/isIPv6, BlockList and SocketAddress. A box has no
// sockets of its own to filter, but programs build BlockLists anyway (Claude Code keeps its
// NO_PROXY rules in one), so these follow Node's behavior without a native layer.

/** a.b.c.d to a 32-bit number, or null. Leading zeros and out-of-range parts are rejected, as in Node. */
export function parseIPv4(s: string): number | null {
	const parts = s.split('.');
	if (parts.length !== 4) return null;
	let n = 0;
	for (const p of parts) {
		if (!/^(?:0|[1-9]\d{0,2})$/.test(p)) return null;
		const v = Number(p);
		if (v > 255) return null;
		n = n * 256 + v;
	}
	return n;
}

/** An IPv6 address (with ::, an embedded IPv4 tail or a %zone) to a 128-bit bigint, or null. */
export function parseIPv6(s: string): bigint | null {
	const addr = s.replace(/%[^%]*$/, '');
	if (!/^[0-9a-fA-F:.]+$/.test(addr) || !addr.includes(':')) return null;
	const halves = addr.split('::');
	if (halves.length > 2) return null;
	const groups = (part: string): number[] | null => {
		if (part === '') return [];
		const out: number[] = [];
		const items = part.split(':');
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (item.includes('.')) {
				if (i !== items.length - 1) return null;
				const v4 = parseIPv4(item);
				if (v4 === null) return null;
				out.push(v4 >>> 16, v4 & 0xffff);
			} else {
				if (!/^[0-9a-fA-F]{1,4}$/.test(item)) return null;
				out.push(parseInt(item, 16));
			}
		}
		return out;
	};
	const head = groups(halves[0]);
	const tail = halves.length === 2 ? groups(halves[1]) : [];
	if (!head || !tail) return null;
	let all: number[];
	if (halves.length === 2) {
		const missing = 8 - head.length - tail.length;
		if (missing < 1) return null;
		all = [...head, ...new Array<number>(missing).fill(0), ...tail];
	} else {
		all = head;
	}
	if (all.length !== 8) return null;
	return all.reduce((acc, g) => (acc << 16n) | BigInt(g), 0n);
}

export function isIPv4(s: unknown): boolean {
	return typeof s === 'string' && parseIPv4(s) !== null;
}

export function isIPv6(s: unknown): boolean {
	return typeof s === 'string' && parseIPv6(s) !== null;
}

export function isIP(s: unknown): 0 | 4 | 6 {
	return isIPv4(s) ? 4 : isIPv6(s) ? 6 : 0;
}

type Family = 'ipv4' | 'ipv6';

function family(type: unknown): Family {
	const t = String(type ?? 'ipv4').toLowerCase();
	if (t !== 'ipv4' && t !== 'ipv6') {
		throw Object.assign(new TypeError(`The argument 'type' must be 'ipv4' or 'ipv6'. Received ${String(type)}`), { code: 'ERR_INVALID_ARG_VALUE' });
	}
	return t;
}

const V4_MAPPED = 0xffffn << 32n;

/** An address in one 128-bit space: IPv4 as its IPv4-mapped IPv6 form, so rules match across families. */
function toBig(address: string, fam: Family): bigint {
	if (fam === 'ipv4') {
		const v4 = parseIPv4(address);
		if (v4 === null) throw Object.assign(new TypeError(`Invalid IPv4 address: ${address}`), { code: 'ERR_INVALID_ADDRESS' });
		return V4_MAPPED | BigInt(v4);
	}
	const v6 = parseIPv6(address);
	if (v6 === null) throw Object.assign(new TypeError(`Invalid IPv6 address: ${address}`), { code: 'ERR_INVALID_ADDRESS' });
	return v6;
}

export class SocketAddress {
	readonly address: string;
	readonly port: number;
	readonly family: Family;
	readonly flowlabel: number;

	constructor(options: { address?: string; port?: number; family?: Family; flowlabel?: number } = {}) {
		this.family = family(options.family);
		this.address = options.address ?? (this.family === 'ipv4' ? '127.0.0.1' : '::');
		toBig(this.address, this.family); // validates
		this.port = options.port ?? 0;
		this.flowlabel = options.flowlabel ?? 0;
	}

	static isSocketAddress(value: unknown): value is SocketAddress {
		return value instanceof SocketAddress;
	}

	static parse(input: string): SocketAddress | undefined {
		const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(input) ?? /^([^:]+)(?::(\d+))?$/.exec(input);
		if (!m) return isIPv6(input) ? new SocketAddress({ address: input, family: 'ipv6' }) : undefined;
		const fam: Family | null = isIPv4(m[1]) ? 'ipv4' : isIPv6(m[1]) ? 'ipv6' : null;
		return fam ? new SocketAddress({ address: m[1], family: fam, port: m[2] ? Number(m[2]) : 0 }) : undefined;
	}

	toJSON(): { address: string; port: number; family: Family; flowlabel: number } {
		return { address: this.address, port: this.port, family: this.family, flowlabel: this.flowlabel };
	}
}

type Rule =
	| { kind: 'Address'; fam: Family; text: string; value: bigint }
	| { kind: 'Range'; fam: Family; text: string; start: bigint; end: bigint }
	| { kind: 'Subnet'; fam: Family; text: string; base: bigint; mask: bigint };

function addressArg(address: string | SocketAddress, type: unknown): [string, Family] {
	if (address instanceof SocketAddress) return [address.address, address.family];
	return [String(address), family(type)];
}

export class BlockList {
	private list: Rule[] = [];

	static isBlockList(value: unknown): value is BlockList {
		return value instanceof BlockList;
	}

	addAddress(address: string | SocketAddress, type?: Family): void {
		const [addr, fam] = addressArg(address, type);
		this.list.push({ kind: 'Address', fam, text: addr, value: toBig(addr, fam) });
	}

	addRange(start: string | SocketAddress, end: string | SocketAddress, type?: Family): void {
		const [s, fam] = addressArg(start, type);
		const [e] = addressArg(end, fam);
		const a = toBig(s, fam);
		const b = toBig(e, fam);
		if (a > b) throw Object.assign(new RangeError('The value of "start" is out of range. It must be <= "end".'), { code: 'ERR_OUT_OF_RANGE' });
		this.list.push({ kind: 'Range', fam, text: `${s}-${e}`, start: a, end: b });
	}

	addSubnet(net: string | SocketAddress, prefix: number, type?: Family): void {
		const [addr, fam] = addressArg(net, type);
		const max = fam === 'ipv4' ? 32 : 128;
		if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) {
			throw Object.assign(new RangeError(`The value of "prefix" is out of range. It must be >= 0 && <= ${max}. Received ${prefix}`), { code: 'ERR_OUT_OF_RANGE' });
		}
		const bits = BigInt(fam === 'ipv4' ? 96 + prefix : prefix);
		const mask = ((1n << bits) - 1n) << (128n - bits);
		this.list.push({ kind: 'Subnet', fam, text: `${addr}/${prefix}`, base: toBig(addr, fam) & mask, mask });
	}

	check(address: string | SocketAddress, type?: Family): boolean {
		const [addr, fam] = addressArg(address, type);
		let value: bigint;
		try {
			value = toBig(addr, fam);
		} catch {
			return false;
		}
		return this.list.some((r) =>
			r.kind === 'Address' ? r.value === value
				: r.kind === 'Range' ? value >= r.start && value <= r.end
					: (value & r.mask) === r.base,
		);
	}

	get rules(): string[] {
		return this.list.map((r) => `${r.kind}: ${r.fam === 'ipv4' ? 'IPv4' : 'IPv6'} ${r.text}`).reverse();
	}
}
