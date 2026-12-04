import { describe, it, expect, afterEach } from 'vitest';
import { Sandbox } from '../../src/sandbox/index.js';
import { CommandRegistry } from '../../src/commands/registry.js';

describe('command fallback', () => {
  let box: Sandbox | undefined;
  afterEach(() => box?.destroy());

  it('resolves names nothing is registered for, with the environment the command would get', async () => {
    box = await Sandbox.create();
    const asked: string[] = [];
    const remove = box.commands.fallback((name, env) => {
      asked.push(name);
      if (env.FLAVOR !== 'on') return undefined;
      return async (ctx) => {
        ctx.stdout.write(`${name} ran with ${ctx.args.join(' ')}\n`);
        return 3;
      };
    });

    // Off: the shell says what it always says.
    const off = await box.commands.run('frobnicate a b');
    expect([off.exitCode, off.stderr]).toEqual([127, 'frobnicate: command not found\n']);

    // On, for one command (a prefix assignment) and through a per-run environment.
    const prefix = await box.commands.run('FLAVOR=on frobnicate a b');
    expect([prefix.exitCode, prefix.stdout]).toEqual([3, 'frobnicate ran with a b\n']);
    const run = await box.commands.run('frobnicate x | cat', { env: { FLAVOR: 'on' } });
    expect(run.stdout).toBe('frobnicate ran with x\n');

    // Registered commands, builtins and functions come first.
    const known = await box.commands.run('echo hi; f() { echo fn; }; f', { env: { FLAVOR: 'on' } });
    expect(known.stdout).toBe('hi\nfn\n');
    expect(asked).not.toContain('echo');
    expect(asked).not.toContain('f');

    remove();
    const removed = await box.commands.run('frobnicate', { env: { FLAVOR: 'on' } });
    expect(removed.exitCode).toBe(127);
  });

  it('asks fallbacks in order and remembers nothing', async () => {
    const registry = new CommandRegistry();
    const calls: string[] = [];
    registry.addFallback((name) => {
      calls.push(`a:${name}`);
      return undefined;
    });
    registry.addFallback(async (name) => {
      calls.push(`b:${name}`);
      return name === 'x' ? async () => 0 : undefined;
    });
    expect(await registry.resolve('x')).toBeTypeOf('function');
    expect(await registry.resolve('x')).toBeTypeOf('function');
    expect(await registry.resolve('y')).toBeUndefined();
    expect(calls).toEqual(['a:x', 'b:x', 'a:x', 'b:x', 'a:y', 'b:y']);
    expect(registry.has('x')).toBe(false);
  });
});
