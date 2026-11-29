import { useEffect, useMemo, useState } from 'react';
import { Kernel } from '@lifo-sh/core';
import { ExamplePanel } from '@/components/example-panel';
import { TerminalArea } from '@/components/terminal-area';
import { FileExplorerView } from '@/components/file-explorer-view';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { createMonacoProvider, setMonacoTheme } from '@/lib/monaco';
import { bootShell } from '@/lib/shell';
import { useTheme } from '@/lib/theme';

/** The sample files every Linux packages example works on. */
export const SAMPLE_FILES: Record<string, string> = {
  'orders.json':
    JSON.stringify(
      {
        orders: [
          { id: 1, customer: 'ada', total: 42.5, items: ['lamp'] },
          { id: 2, customer: 'linus', total: 310, items: ['desk', 'lamp'] },
          { id: 3, customer: 'grace', total: 95, items: ['chair'] },
          { id: 4, customer: 'ada', total: 18, items: ['bulb', 'cable'] },
        ],
      },
      null,
      2,
    ) + '\n',
  'sales.csv': 'region,product,units,price\nEU,lamp,12,40\nUS,lamp,30,38\nEU,desk,4,320\nAPAC,chair,18,95\nUS,desk,9,310\n',
  'notes/todo.md': '# Launch\n\n- TODO: write the docs page\n- done: playground example\n- TODO: landing page line\n',
  'notes/ideas.txt': 'nix in the box\nTODO: try python3 from nixpkgs\n',
  'schema.sql':
    "create table orders(id int, customer text, total real);\n" +
    "insert into orders values (1,'ada',42.5),(2,'linus',310),(3,'grace',95),(4,'ada',18);\n" +
    'select customer, sum(total) as spent from orders group by customer order by spent desc;\n',
  'hello.c': '#include <stdio.h>\nint main(void) { printf("hello from C, compiled in the box\\n"); return 0; }\n',
  'report.py':
    'import csv, platform\n' +
    'rows = list(csv.DictReader(open("sales.csv")))\n' +
    'print(platform.python_implementation(), platform.python_version(), platform.machine())\n' +
    'print(sum(int(r["units"]) * int(r["price"]) for r in rows))\n',
};

/**
 * A box with SAMPLE_FILES and a README of commands in `dir`, its file explorer and a terminal.
 * Every command a README lists was run against these files.
 */
export function LinuxPackagesPanel({ title, subtitle, dir, readme, splitId }: { title: string; subtitle: React.ReactNode; dir: string; readme: string; splitId: string }) {
  const editorProvider = useMemo(() => createMonacoProvider(), []);
  const [kernel, setKernel] = useState<Kernel | null>(null);
  const { mode } = useTheme();

  useEffect(() => {
    setMonacoTheme(mode);
  }, [mode]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const k = new Kernel();
      await k.boot({ persist: false });
      if (cancelled) return;
      for (const [name, text] of Object.entries({ 'README.md': readme, ...SAMPLE_FILES })) {
        const path = `${dir}/${name}`;
        k.vfs.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        k.vfs.writeFile(path, text);
      }
      setKernel(k);
    })();
    return () => {
      cancelled = true;
    };
  }, [dir, readme]);

  const box = kernel ? { kernel, env: kernel.getDefaultEnv() } : null;

  return (
    <ExamplePanel title={title} subtitle={subtitle}>
      {kernel ? (
        <ResizablePanelGroup direction="vertical" autoSaveId={splitId} className="flex-1 min-h-0">
          <ResizablePanel defaultSize={50} minSize={25}>
            <div className="w-full h-full overflow-hidden">
              <FileExplorerView vfs={kernel.vfs} cwd={dir} editorProvider={editorProvider} className="w-full h-full" />
            </div>
          </ResizablePanel>
          <ResizableHandle className="my-0.5" />
          <ResizablePanel defaultSize={50} minSize={15}>
            <TerminalArea box={box} bootTab={(term) => void bootShell(term, kernel, { cwd: dir })} />
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : null}
    </ExamplePanel>
  );
}
