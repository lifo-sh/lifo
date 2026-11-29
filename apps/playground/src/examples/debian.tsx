import { LinuxPackagesPanel } from '@/examples/linux-packages';

// Every command here was run against the example's files (SAMPLE_FILES).
const README = `# Debian in a Lifo box

Debian 13 with apt, in a Linux kernel compiled to WebAssembly, working on the files in
this folder. Nothing downloads until you type debian, apt or apt-get; the Debian image
(74 MB) is read in pieces, as programs need them.

    debian -c 'cat /etc/debian_version; uname -m'
    apt install sqlite3
    debian sqlite3 shop.db < schema.sql               # then: ls -la shop.db
    apt install ripgrep
    debian rg -n TODO notes
    debian                                            # a shell in Debian; exit to leave

## Commands Lifo doesn't have

    export LIFO_LINUX=debian

What apt installs stays in this browser for every box on this site;
debian --reset throws it away.
`;

export default function DebianExample() {
  return (
    <LinuxPackagesPanel
      title="Debian (apt)"
      dir="/home/user/debian"
      readme={README}
      splitId="pg-debian-split"
      subtitle={
        <>
          Debian with <code>apt</code>, in a Linux kernel compiled to WebAssembly, on this folder&apos;s files. Try{' '}
          <code>apt install sqlite3</code> then <code>debian sqlite3 shop.db &lt; schema.sql</code>; README.md lists more. In the
          browser, apt reads what it installs from the image as it goes, so a first install takes a while.
        </>
      }
    />
  );
}
