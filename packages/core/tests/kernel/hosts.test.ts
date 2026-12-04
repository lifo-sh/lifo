import { describe, it, expect } from 'vitest';
import { parseHosts, resolveHost, isLoopbackAddress, isIpAddress } from '../../src/kernel/network/hosts.js';

const HOSTS = `# The box's /etc/hosts
127.0.0.1       localhost
::1             localhost ip6-localhost ip6-loopback

127.0.0.1	myapp.test api.myapp.test   # two names, a tab and a trailing comment
  ::1 v6only.test
10.1.2.3 intranet.test
93.184.215.14 Example.TEST
# 127.0.0.1 commented.test
not-an-ip broken.test
127.0.0.2 second.test
198.51.100.7 second.test
`;

describe('parseHosts', () => {
  it('reads every name on a line, skipping comments, blank lines and bad addresses', () => {
    const hosts = parseHosts(HOSTS);
    expect(hosts.get('myapp.test')).toEqual(['127.0.0.1']);
    expect(hosts.get('api.myapp.test')).toEqual(['127.0.0.1']);
    expect(hosts.get('ip6-loopback')).toEqual(['::1']);
    expect(hosts.get('v6only.test')).toEqual(['::1']);
    expect(hosts.get('localhost')).toEqual(['127.0.0.1', '::1']);
    expect(hosts.has('commented.test')).toBe(false);
    expect(hosts.has('broken.test')).toBe(false);
    expect(hosts.has('#')).toBe(false);
    expect(hosts.has('comment')).toBe(false);
  });

  it('lowercases names and keeps addresses in file order', () => {
    const hosts = parseHosts(HOSTS);
    expect(hosts.get('example.test')).toEqual(['93.184.215.14']);
    expect(hosts.get('second.test')).toEqual(['127.0.0.2', '198.51.100.7']);
  });

  it('accepts CRLF line endings', () => {
    expect(parseHosts('127.0.0.1 a.test\r\n10.0.0.1 b.test\r\n').get('b.test')).toEqual(['10.0.0.1']);
  });
});

describe('isLoopbackAddress', () => {
  it('knows 127.0.0.0/8, ::1 and the unspecified addresses', () => {
    for (const a of ['127.0.0.1', '127.1.2.3', '127.255.255.254', '0.0.0.0', '::1', '[::1]', '0:0:0:0:0:0:0:1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
      expect(isLoopbackAddress(a), a).toBe(true);
    }
  });

  it('rejects every other address and non-addresses', () => {
    for (const a of ['128.0.0.1', '10.0.0.1', '192.168.1.1', '::2', 'fe80::1', '::ffff:10.0.0.1', '127.0.0.256', 'localhost', '']) {
      expect(isLoopbackAddress(a), a).toBe(false);
    }
  });

  it('isIpAddress tells literals from names', () => {
    expect(isIpAddress('1.2.3.4')).toBe(true);
    expect(isIpAddress('2001:db8::1')).toBe(true);
    expect(isIpAddress('[2001:db8::1]')).toBe(true);
    expect(isIpAddress('1.2.3')).toBe(false);
    expect(isIpAddress('example.com')).toBe(false);
    expect(isIpAddress(':::')).toBe(false);
  });
});

describe('resolveHost', () => {
  it('treats localhost and *.localhost as the box, with or without /etc/hosts', () => {
    expect(resolveHost('localhost').kind).toBe('loopback');
    expect(resolveHost('LOCALHOST.').kind).toBe('loopback');
    expect(resolveHost('app.localhost', HOSTS).kind).toBe('loopback');
  });

  it('treats loopback literals as the box', () => {
    expect(resolveHost('127.0.0.1')).toEqual({ kind: 'loopback', address: '127.0.0.1' });
    expect(resolveHost('[::1]')).toEqual({ kind: 'loopback', address: '::1' });
    expect(resolveHost('0.0.0.0').kind).toBe('loopback');
  });

  it('follows /etc/hosts to loopback, including IPv6-only entries', () => {
    expect(resolveHost('myapp.test', HOSTS)).toEqual({ kind: 'loopback', address: '127.0.0.1' });
    expect(resolveHost('API.myapp.test', HOSTS)).toEqual({ kind: 'loopback', address: '127.0.0.1' });
    expect(resolveHost('v6only.test', HOSTS)).toEqual({ kind: 'loopback', address: '::1' });
  });

  it('follows /etc/hosts to another address, first entry winning', () => {
    expect(resolveHost('intranet.test', HOSTS)).toEqual({ kind: 'address', address: '10.1.2.3' });
    expect(resolveHost('example.test', HOSTS)).toEqual({ kind: 'address', address: '93.184.215.14' });
    expect(resolveHost('second.test', HOSTS)).toEqual({ kind: 'loopback', address: '127.0.0.2' });
  });

  it('leaves other names and public literals to the network', () => {
    expect(resolveHost('example.com', HOSTS)).toEqual({ kind: 'name', name: 'example.com' });
    expect(resolveHost('commented.test', HOSTS)).toEqual({ kind: 'name', name: 'commented.test' });
    expect(resolveHost('myapp.test', null)).toEqual({ kind: 'name', name: 'myapp.test' });
    expect(resolveHost('93.184.215.14')).toEqual({ kind: 'address', address: '93.184.215.14' });
  });

  it('reads the text it is given each time, so an edit applies to the next lookup', () => {
    let file = '127.0.0.1 localhost\n';
    expect(resolveHost('later.test', file).kind).toBe('name');
    file += '127.0.0.1 later.test\n';
    expect(resolveHost('later.test', file).kind).toBe('loopback');
    file = file.replace('127.0.0.1 later.test', '203.0.113.9 later.test');
    expect(resolveHost('later.test', file)).toEqual({ kind: 'address', address: '203.0.113.9' });
  });
});
