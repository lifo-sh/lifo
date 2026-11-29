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

