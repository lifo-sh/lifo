// The few POSIX path helpers bun needs, so the package imports nothing from Lifo at run time.

function normalize(path: string): string {
	const out: string[] = [];
	for (const part of path.split('/')) {
		if (part === '' || part === '.') continue;
		if (part === '..') out.pop();
		else out.push(part);
	}
	return '/' + out.join('/');
}

export function join(...parts: string[]): string {
	return normalize(parts.filter(Boolean).join('/'));
}

export function resolve(from: string, path: string): string {
	return normalize(path.startsWith('/') ? path : `${from}/${path}`);
}

export function dirname(path: string): string {
	const p = normalize(path);
	return p.slice(0, p.lastIndexOf('/')) || '/';
}

export function basename(path: string): string {
	const p = normalize(path);
	return p.slice(p.lastIndexOf('/') + 1);
}
