/**
 * A Next.js App Router app, the shape create-next-app scaffolds (without Tailwind or
 * TypeScript): a server-rendered page, a client component, and a route handler the page calls,
 * so the preview shows server rendering, hydration (the counter), server code answering the
 * browser (app/api/hello) and Fast Refresh.
 */
export function nextAppFiles(root: string): Record<string, string> {
	const files: Record<string, string> = {};

	files[`${root}/package.json`] = JSON.stringify({
		name: root.split('/').pop(),
		version: '0.1.0',
		private: true,
		scripts: { dev: 'next dev', build: 'next build', start: 'next start' },
		dependencies: { next: '16.4.6', react: '19.2.3', 'react-dom': '19.2.3' },
	}, null, 2);

	files[`${root}/app/layout.js`] = `import './globals.css';

export const metadata = {
  title: 'Next.js in Lifo',
  description: 'A Next.js app running in your browser',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`;

	files[`${root}/app/page.js`] = `import Counter from './counter';
import ApiDemo from './api-demo';

export default function Home() {
  return (
    <main>
      <h1>Next.js inside Lifo</h1>
      <p>This page was rendered on the server by Next.js running in your browser.</p>
      <Counter />
      <ApiDemo />
      <p className="hint">Edit <code>app/page.js</code> and save to see Fast Refresh.</p>
    </main>
  );
}
`;

	// A route handler: server code in the box, which the page calls with fetch().
	files[`${root}/app/api/hello/route.js`] = `// GET /api/hello: runs on the server, inside the box, like any Next.js route handler.
// The count lives in the server's memory: it goes up with every call until next dev restarts
// (React's dev mode runs the page's effect twice, so the first load counts two).
let calls = 0;

export async function GET(request) {
  calls += 1;
  const name = new URL(request.url).searchParams.get('name') ?? 'there';
  return Response.json({
    message: \`Hello, \${name}, from a route handler\`,
    calls,
    node: process.version,
    time: new Date().toISOString(),
  });
}
`;

	files[`${root}/app/api-demo.js`] = `'use client';

import { useEffect, useState } from 'react';

export default function ApiDemo() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  async function call() {
    try {
      const res = await fetch('/api/hello?name=Lifo', { cache: 'no-store' });
      if (!res.ok) throw new Error(\`HTTP \${res.status}\`);
      setData(await res.json());
      setError(null);
    } catch (e) {
      setError(String(e.message ?? e));
    }
  }

  useEffect(() => { call(); }, []);

  return (
    <section className="api">
      <button onClick={call}>Call /api/hello</button>
      <p className="api-result">
        {error
          ? \`Error: \${error}\`
          : data
            ? \`\${data.message} · \${data.calls} calls answered · Node \${data.node}\`
            : 'Calling /api/hello…'}
      </p>
    </section>
  );
}
`;

	files[`${root}/app/counter.js`] = `'use client';

import { useState } from 'react';

export default function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>count is {count}</button>;
}
`;

	files[`${root}/app/globals.css`] = `body {
  font-family: system-ui, sans-serif;
  display: grid;
  place-items: center;
  min-height: 100vh;
  margin: 0;
}
main { text-align: center; }
button { font-size: 1em; padding: 0.6em 1.2em; cursor: pointer; }
.api { margin-top: 1.5em; }
.api-result { font-family: ui-monospace, monospace; font-size: 0.9em; }
.hint { color: #666; }
`;

	return files;
}
