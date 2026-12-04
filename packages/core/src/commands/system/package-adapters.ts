/**
 * Package adapters: a way for code outside core to fit an npm package to a box without
 * changing the package on disk. Core has none built in; the playground and lifo-sh register
 * the ones they want (Next.js's is the lifo-adapter-next package):
 *
 *   import { registerPackageAdapter } from '@lifo-sh/core';
 *   import nextAdapter from 'lifo-adapter-next';
 *   registerPackageAdapter(nextAdapter);
 *
 * An adapter can rewrite a module's source as `node` loads it, and give a program
 * environment defaults. Adapters apply to every box in this JavaScript realm (a page, a Web
 * Worker, a Node process).
 */

export interface PackageAdapter {
	/** Names the adapter. Registering another with the same name replaces it. */
	name: string;
	/** Module files `adapt` applies to, matched against the module's absolute filename. */
	files?: RegExp;
	/** The source to run for a matching module. Return it unchanged when the code it expects isn't there. */
	adapt?(source: string, filename: string): string;
	/** Environment defaults for a program `node` runs, from its entry file and arguments. The program's own environment wins. */
	env?(entry: string, args: string[], env: Record<string, string>): Record<string, string> | undefined;
}

const adapters = new Map<string, PackageAdapter>();

/** Register an adapter for every box in this realm. Returns a function that removes it. */
export function registerPackageAdapter(adapter: PackageAdapter): () => void {
	adapters.set(adapter.name, adapter);
	return () => {
		if (adapters.get(adapter.name) === adapter) adapters.delete(adapter.name);
	};
}

/** The module's source with every matching adapter applied, in the order they were registered. */
export function adaptPackageSource(filename: string, source: string): string {
	let out = source;
	for (const adapter of adapters.values()) {
		if (adapter.adapt && adapter.files?.test(filename)) out = adapter.adapt(out, filename);
	}
	return out;
}

/** The environment defaults the adapters give a program. */
export function packageAdapterEnv(entry: string, args: string[], env: Record<string, string>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const adapter of adapters.values()) Object.assign(out, adapter.env?.(entry, args, env));
	return out;
}
