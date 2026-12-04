import { describe, it, expect } from 'vitest';
import { BlockList, SocketAddress, isIP, isIPv4, isIPv6 } from '../../src/node-compat/blocklist.js';

describe('node:net isIP', () => {
	it('tells IPv4, IPv6 and names apart', () => {
		expect(isIP('127.0.0.1')).toBe(4);
		expect(isIP('::1')).toBe(6);
		expect(isIP('::ffff:10.0.0.1')).toBe(6);
		expect(isIP('fe80::1%eth0')).toBe(6);
		expect(isIP('2001:db8:85a3:0:0:8a2e:370:7334')).toBe(6);
		// Not addresses: hex-looking names, bad parts, two '::'.
		for (const s of ['beef', 'localhost', '1.2.3', '256.1.1.1', '01.2.3.4', '1::2::3', '', 'example.com']) expect(isIP(s)).toBe(0);
		expect(isIPv4('10.1.2.3')).toBe(true);
		expect(isIPv6('10.1.2.3')).toBe(false);
	});
});

describe('node:net BlockList', () => {
	it('matches addresses, ranges and subnets (Claude Code keeps NO_PROXY rules in one)', () => {
		const list = new BlockList();
		list.addSubnet('127.0.0.0', 8, 'ipv4');
		list.addAddress('::1', 'ipv6');
		list.addRange('10.0.0.10', '10.0.0.20');
		list.addSubnet('fd00::', 8, 'ipv6');
		expect(list.check('127.1.2.3')).toBe(true);
		expect(list.check('128.0.0.1')).toBe(false);
		expect(list.check('::1', 'ipv6')).toBe(true);
		expect(list.check('10.0.0.15')).toBe(true);
		expect(list.check('10.0.0.21')).toBe(false);
		expect(list.check('fdab::1', 'ipv6')).toBe(true);
		expect(list.check('fe80::1', 'ipv6')).toBe(false);
		// IPv4-mapped IPv6 matches IPv4 rules, as in Node.
		expect(list.check('::ffff:127.0.0.1', 'ipv6')).toBe(true);
		expect(list.check('not an address')).toBe(false);
		expect(list.rules).toEqual(['Subnet: IPv6 fd00::/8', 'Range: IPv4 10.0.0.10-10.0.0.20', 'Address: IPv6 ::1', 'Subnet: IPv4 127.0.0.0/8']);
		expect(BlockList.isBlockList(list)).toBe(true);
	});

	it('takes SocketAddress objects and rejects bad input like Node', () => {
		const list = new BlockList();
		list.addAddress(new SocketAddress({ address: '192.168.1.1' }));
		expect(list.check(new SocketAddress({ address: '192.168.1.1', port: 80 }))).toBe(true);
		expect(() => list.addSubnet('10.0.0.0', 33)).toThrow(RangeError);
		expect(() => list.addRange('10.0.0.5', '10.0.0.1')).toThrow(RangeError);
		expect(() => list.addAddress('1.2.3.4', 'ipv5' as never)).toThrow(TypeError);
		expect(SocketAddress.parse('[::1]:8080')?.toJSON()).toEqual({ address: '::1', port: 8080, family: 'ipv6', flowlabel: 0 });
		expect(SocketAddress.parse('1.2.3.4:80')?.port).toBe(80);
	});
});
