import { useEffect, useMemo, useState } from 'react';
import { Kernel } from '@lifo-sh/core';
import { ExamplePanel } from '@/components/example-panel';
import { TerminalArea } from '@/components/terminal-area';
import { FileExplorerView } from '@/components/file-explorer-view';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { createMonacoProvider, setMonacoTheme } from '@/lib/monaco';
import { bootShell } from '@/lib/shell';
import { useTheme } from '@/lib/theme';

const DIR = '/home/user/linux';

// Files the commands in README.md work on. Every command listed there was run against these.
const FILES: Record<string, string> = {
  'README.md': `# Linux packages in a Lifo box

Real Linux programs, run in a Linux kernel compiled to WebAssembly (unkernel) against
the files in this folder. Nothing downloads until you type one of these commands.

## Alpine (apk)

    alpine -c 'cat /etc/alpine-release; pwd; ls'
    apk add jq
    alpine jq '[.orders[].total] | add' orders.json
    apk add miller                                    # from community, added when needed
    alpine mlr --icsv --opprint sort -nr units sales.csv
    alpine -c 'grep -rn TODO notes | sort > todo.txt'    # then: cat todo.txt
    alpine                                            # a shell in Alpine; exit to leave

## Debian (apt)

    apt install sqlite3
    debian sqlite3 shop.db < schema.sql               # then: ls -la shop.db
    debian -c 'cat /etc/debian_version; uname -m'

## Commands Lifo doesn't have

    export LIFO_LINUX=alpine
    jq -r '.orders[].customer' orders.json | sort | uniq -c
    figlet Lifo                                       # installed from Alpine on first use

## Nix (nixpkgs)

    nix run nixpkgs#hello
    nix shell nixpkgs#jq -c jq '[.orders[].total] | add' orders.json
    nix run nixpkgs#ripgrep -- -n TODO notes
    nix-shell -p cowsay --run 'cowsay hello from nixpkgs'

What apk and apt install stays in this browser for every box on this site;
alpine --reset and debian --reset throw it away. The first alpine downloads
the 4 MB Alpine image; debian reads its 74 MB image in pieces, as needed.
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

export default function LinuxExample() {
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
      title="Linux packages"
      subtitle={
        <>
          Alpine with <code>apk</code>, Debian with <code>apt</code>, and nixpkgs with <code>nix</code>: real Linux
          programs, run in a Linux kernel compiled to WebAssembly against this folder&apos;s files. Try{' '}
          <code>apk add jq</code> then <code>alpine jq &apos;[.orders[].total] | add&apos; orders.json</code>,{' '}
          <code>apt install sqlite3</code>, or <code>nix run nixpkgs#hello</code>; README.md lists more. The first
          command loads the kernel (about 12 MB).
        </>
      }
    >
      {kernel ? (
        <ResizablePanelGroup direction="vertical" autoSaveId="pg-linux-split" className="flex-1 min-h-0">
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
