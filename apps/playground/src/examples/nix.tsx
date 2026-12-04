import { useEffect, useMemo, useState } from 'react';
import { Kernel } from '@lifo-sh/core';
import { ExamplePanel } from '@/components/example-panel';
import { TerminalArea } from '@/components/terminal-area';
import { FileExplorerView } from '@/components/file-explorer-view';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { createMonacoProvider, setMonacoTheme } from '@/lib/monaco';
import { bootShell } from '@/lib/shell';
import { useTheme } from '@/lib/theme';

const DIR = '/home/user/nix';

// Files the commands in README.md work on. Every command listed there was run against these.
const FILES: Record<string, string> = {
  'README.md': `# Nix packages in a Lifo box

Real nixpkgs binaries, built for aarch64 by Hydra and fetched from cache.nixos.org,
run in a Linux kernel compiled to WebAssembly. Nothing downloads until you type nix.
Each one reads and writes the files in this folder.

    nix run nixpkgs#hello
    nix shell nixpkgs#jq -c jq '[.orders[].total] | add' orders.json
    nix run nixpkgs#ripgrep -- -n TODO notes
    nix shell nixpkgs#miller -c mlr --icsv --opprint sort -nr units sales.csv
    nix shell nixpkgs#sqlite -c sqlite3 shop.db < schema.sql      # then: ls -la shop.db
    nix run nixpkgs#figlet -- Lifo + Nix
    nix-shell -p cowsay --run 'cowsay hello from nixpkgs'
    nix shell nixpkgs#python3 -c python3 -c 'import platform; print(platform.machine())'
    nix shell nixpkgs#python3                                    # a shell with python3; exit to leave

The first run of a package downloads it and what it needs (glibc alone is 7.5 MiB);
later runs come from the cache.
`,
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
};

export default function NixExample() {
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
      for (const [name, text] of Object.entries(FILES)) {
        const path = `${DIR}/${name}`;
        k.vfs.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        k.vfs.writeFile(path, text);
      }
      setKernel(k);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const box = kernel ? { kernel, env: kernel.getDefaultEnv() } : null;

  return (
    <ExamplePanel
      title="Nix packages"
      subtitle={
        <>
          Real nixpkgs binaries in the box: fetched from cache.nixos.org (each one&apos;s signature checked) and run in a
          Linux kernel compiled to WebAssembly, against this folder&apos;s files. Try <code>nix run nixpkgs#hello</code>,{' '}
          <code>nix run nixpkgs#ripgrep -- -n TODO notes</code> or <code>nix shell nixpkgs#sqlite -c sqlite3 shop.db &lt; schema.sql</code>;
          README.md lists more. The first <code>nix</code> loads the kernel (about 12 MB).
        </>
      }
    >
      {kernel ? (
        <ResizablePanelGroup direction="vertical" autoSaveId="pg-nix-split" className="flex-1 min-h-0">
          <ResizablePanel defaultSize={50} minSize={25}>
            <div className="w-full h-full overflow-hidden">
              <FileExplorerView vfs={kernel.vfs} cwd={DIR} editorProvider={editorProvider} className="w-full h-full" />
            </div>
          </ResizablePanel>
          <ResizableHandle className="my-0.5" />
          <ResizablePanel defaultSize={50} minSize={15}>
            <TerminalArea box={box} bootTab={(term) => void bootShell(term, kernel, { cwd: DIR })} />
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : null}
    </ExamplePanel>
  );
}
