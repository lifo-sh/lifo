import { LinuxPackagesPanel } from '@/examples/linux-packages';

// Every command here was run against the example's files (SAMPLE_FILES).
const README = `# Nix packages in a Lifo box

Real nixpkgs binaries, built for aarch64 by Hydra and fetched from cache.nixos.org (each
one's signature checked), run in a Linux kernel compiled to WebAssembly against the files
in this folder. Nothing downloads until you type nix.

    nix run nixpkgs#hello
    nix shell nixpkgs#jq -c jq '[.orders[].total] | add' orders.json
    nix run nixpkgs#ripgrep -- -n TODO notes
    nix shell nixpkgs#miller -c mlr --icsv --opprint sort -nr units sales.csv
    nix shell nixpkgs#sqlite -c sqlite3 shop.db < schema.sql      # then: ls -la shop.db
    nix run nixpkgs#figlet -- Lifo + Nix
    nix-shell -p cowsay --run 'cowsay hello from nixpkgs'
    nix shell nixpkgs#python3 -c python3 report.py
    nix shell nixpkgs#python3                                    # a shell with python3; exit to leave

The first run of a package downloads it and what it needs (glibc alone is 7.5 MiB);
later runs come from the cache.
`;

export default function NixExample() {
  return (
    <LinuxPackagesPanel
      title="Nix packages"
      dir="/home/user/nix"
      readme={README}
      splitId="pg-nix-split"
      subtitle={
        <>
          Real nixpkgs binaries from cache.nixos.org, run in a Linux kernel compiled to WebAssembly on this folder&apos;s files. Try{' '}
          <code>nix run nixpkgs#hello</code>, <code>nix run nixpkgs#ripgrep -- -n TODO notes</code> or{' '}
          <code>nix shell nixpkgs#sqlite -c sqlite3 shop.db &lt; schema.sql</code>; README.md lists more.
        </>
      }
    />
  );
}
