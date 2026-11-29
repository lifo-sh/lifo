import { describe, it, expect } from 'vitest';
import { createInteractiveStdin } from '../../src/node-compat/process.js';
import { TerminalStdin } from '../../src/shell/terminal-stdin.js';

describe("process.stdin in paused mode ('readable' + read())", () => {
	it('hands keys to a readable reader, as Ink (Claude Code) reads them', async () => {
		const term = new TerminalStdin();
		let raw = false;
		const stdin = createInteractiveStdin(term, (v) => { raw = v; }, true) as unknown as {
			setRawMode(v: boolean): void; setEncoding(e: string): void; on(e: string, f: () => void): void; read(): string | null;
			isReadingRaw(): boolean;
		};
		stdin.setRawMode(true);
		stdin.setEncoding('utf8');
		const got: string[] = [];
		stdin.on('readable', () => { let c; while ((c = stdin.read()) !== null) got.push(c); });
		expect(raw).toBe(true);
		// A raw-mode reader keeps the program alive (the run waits on the person).
		expect(stdin.isReadingRaw()).toBe(true);
		term.feed('a');
		term.feed('\r');
		await new Promise((r) => setTimeout(r, 10));
		expect(got.join('')).toBe('a\r');
		stdin.setRawMode(false);
		expect(stdin.isReadingRaw()).toBe(false);
	});
});

describe('process.stdout and stderr', () => {
	it('are writable, as in Node (Claude Code exits as an orphan when stdout.writable is false)', async () => {
		const { Sandbox } = await import('../../src/sandbox/Sandbox.js');
		const sb = await Sandbox.create({ persist: false });
		const r = await sb.commands.run(`node -e "console.log(process.stdout.writable, process.stderr.writable, process.stdin.readable)"`, { timeout: 20000 });
		expect(r.stdout.trim()).toBe('true true true');
	});
});

describe('a terminal, as programs see it', () => {
	it('reports a TTY, its size and 24-bit color on an interactive run', async () => {
		const { createModuleMap } = await import('../../src/node-compat/index.js');
		const { createProcess } = await import('../../src/node-compat/process.js');
		const { VFS } = await import('../../src/kernel/vfs/index.js');
		const out = { write() {} };
		const map = createModuleMap({ vfs: new VFS(), cwd: '/', env: {}, stdout: out, stderr: out, argv: [], interactive: true } as never);
		const tty = map.tty() as { isatty(fd: number): boolean; default: { isatty(fd: number): boolean } };
		// chalk's supports-color reads tty.isatty(1), through the default export
		expect([tty.isatty(1), tty.default.isatty(1), tty.isatty(5)]).toEqual([true, true, false]);
		const proc = createProcess({ argv: [], env: { COLUMNS: '141', LINES: '43' }, cwd: '/', stdout: out, stderr: out, interactive: true } as never) as unknown as { stdout: { columns: number; rows: number; getColorDepth(): number } };
		expect([proc.stdout.columns, proc.stdout.rows, proc.stdout.getColorDepth()]).toEqual([141, 43, 24]);
		const off = createModuleMap({ vfs: new VFS(), cwd: '/', env: {}, stdout: out, stderr: out, argv: [] } as never).tty() as { isatty(fd: number): boolean };
		expect(off.isatty(1)).toBe(false);
	});
});

