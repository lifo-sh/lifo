/**
 * The `await` half of Lifo's async context (async-context.ts). A native `await` resumes the
 * async function without any code of ours running, so the active stores would be whatever ran
 * last. Each `await X` in a module the node runner loads becomes
 *
 *   __lifoAsync.r(__lifoAsync.s(), await X)
 *
 * Arguments evaluate left to right, so `s()` captures the frame before the function suspends
 * and `r()` restores it as the function resumes, before the awaited value is used. The rewrite
 * only inserts text on the same line, so line numbers in stack traces don't move.
 */
import { parse } from 'acorn';

const OPEN = '__lifoAsync.r(__lifoAsync.s(), ';

interface AstNode {
	type: string;
	start: number;
	end: number;
	[key: string]: unknown;
}

type Edit = { start: number; end: number; text: string };

/**
 * The edits for every AwaitExpression in the program, and for every `eval("...")` of a string
 * literal: webpack's eval-source-map builds (Next.js's dev server bundle) keep each module's
 * code in one, so its awaits are rewritten inside the string.
 */
function contextEdits(program: AstNode): Edit[] {
	const edits: Edit[] = [];
	const stack: unknown[] = [program];
	while (stack.length > 0) {
		const value = stack.pop();
		if (Array.isArray(value)) {
			for (const item of value) stack.push(item);
			continue;
		}
		if (!value || typeof value !== 'object') continue;
		const node = value as AstNode;
		if (typeof node.type !== 'string') continue;
		if (node.type === 'AwaitExpression') {
			edits.push({ start: node.start, end: node.start, text: OPEN }, { start: node.end, end: node.end, text: ')' });
		} else if (node.type === 'CallExpression') {
			const callee = node.callee as AstNode | undefined;
			const [arg] = (node.arguments as AstNode[] | undefined) ?? [];
			if (callee?.type === 'Identifier' && callee.name === 'eval' && arg?.type === 'Literal' && typeof arg.value === 'string') {
				const code = instrumentAwaits(arg.value);
				if (code !== arg.value) edits.push({ start: arg.start, end: arg.end, text: JSON.stringify(code) });
			}
		}
		for (const key in node) {
			if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
			const child = node[key];
			if (child && typeof child === 'object') stack.push(child);
		}
	}
	return edits;
}

/**
 * `source` with every `await` carrying the async context. Returned unchanged when it has no
 * `await` or doesn't parse (that module then loses the context after an await, as before).
 */
export function instrumentAwaits(source: string): string {
	if (!/\bawait\b/.test(source)) return source;
	let program: AstNode;
	try {
		program = parse(source, {
			ecmaVersion: 'latest',
			sourceType: 'script',
			allowReturnOutsideFunction: true,
			allowAwaitOutsideFunction: true,
			allowHashBang: true,
			allowImportExportEverywhere: true,
			allowSuperOutsideMethod: true,
		}) as unknown as AstNode;
	} catch {
		return source;
	}
	const edits = contextEdits(program);
	if (edits.length === 0) return source;
	// In source order; at one position a closing paren goes before anything that opens there.
	edits.sort((a, b) => a.start - b.start || (a.text === ')' ? -1 : 1) - (b.text === ')' ? -1 : 1));
	let out = '';
	let at = 0;
	for (const edit of edits) {
		out += source.slice(at, edit.start) + edit.text;
		at = edit.end;
	}
	return out + source.slice(at);
}

/**
 * Does this ESM source use top-level await (#183), and what does it statically
 * import? Parsed as an ES module and walked: an `await` (or `for await`) at
 * function depth 0 is top-level — inside a function (including a class static
 * block) it is not. Static import/export-from specifiers are collected so the
 * caller can resolve and recursively check them; a dynamic import() is not
 * static and does not taint its importer. Returns null when the source does not
 * parse as an ES module (the caller then treats the module as clean).
 */
export type EsmTlaScan = { hasTla: boolean; imports: string[] };

export function scanEsmTla(source: string): EsmTlaScan | null {
	type ScanNode = { type: string; [key: string]: unknown };
	let program: unknown;
	try {
		program = parse(source, {
			ecmaVersion: 'latest',
			sourceType: 'module',
			allowHashBang: true,
			allowImportExportEverywhere: true,
		});
	} catch {
		return null;
	}
	const imports: string[] = [];
	let hasTla = false;
	const walk = (node: unknown, depth: number): void => {
		if (!node || typeof node !== 'object') return;
		const n = node as ScanNode;
		switch (n.type) {
			case 'FunctionDeclaration':
			case 'FunctionExpression':
			case 'ArrowFunctionExpression':
			case 'StaticBlock':
				// The body evaluates at its own depth: an await inside is not top-level.
				walk(n.body, depth + 1);
				return;
			case 'AwaitExpression':
				if (depth === 0) hasTla = true;
				break;
			case 'ForOfStatement':
				// `for await (... of ...)` suspends too — but only at the top level: inside an
				// async function it is ordinary code, and flagging it would taint the module.
				if (depth === 0 && n.await === true) hasTla = true;
				break;
			case 'ImportDeclaration':
			case 'ExportAllDeclaration': {
				const src = n.source as { value?: unknown } | null;
				if (src && typeof src.value === 'string') imports.push(src.value);
				return;
			}
			case 'ExportNamedDeclaration': {
				const src = n.source as { value?: unknown } | null;
				if (src && typeof src.value === 'string') { imports.push(src.value); return; }
				// `export <declaration>` carries no source: the declaration still evaluates at
				// the top level, so `export const x = await …` is top-level await.
				if (n.declaration) walk(n.declaration, depth);
				return;
			}
			case 'ImportExpression':
				// Dynamic import(): not a static edge (its specifier is never awaited as a
				// dependency), but its argument can suspend — `import(await …)` — so the
				// generic walk below descends into it.
				break;
			default:
				break;
		}
		for (const key of Object.keys(n)) {
			if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
			const value = n[key];
			if (Array.isArray(value)) {
				for (const child of value) walk(child, depth);
			} else {
				walk(value, depth);
			}
		}
	};
	walk(program, 0);
	return { hasTla, imports };
}

/**
 * A cheap check for top-level await in a module's CommonJS form, so that only a module
 * that may have it is parsed (#183). Code inside a class static block may not await, and
 * compiling (never running) it there is far faster than a second parse. `false` proves
 * there is no top-level await; `true` may also be `arguments` or a `return` at the top,
 * and the caller then parses to find out.
 */
export function mayAwaitAtTopLevel(cjs: string): boolean {
	try {
		new Function(`(class { static {\n${cjs}\n} })`);
		return false;
	} catch {
		return true;
	}
}
