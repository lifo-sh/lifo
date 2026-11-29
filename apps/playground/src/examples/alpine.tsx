import { LinuxPackagesPanel } from '@/examples/linux-packages';

// Every command here was run against the example's files (SAMPLE_FILES).
const README = `# Alpine in a Lifo box

Alpine Linux 3.24 with apk, in a Linux kernel compiled to WebAssembly, working on the
files in this folder. Nothing downloads until you type alpine or apk; the first one
loads the kernel (about 12 MB) and the Alpine image (about 4 MB).

    alpine -c 'cat /etc/alpine-release; uname -m'
    apk add jq
    alpine jq '[.orders[].total] | add' orders.json
    apk add miller                                    # from community, added when needed
    alpine mlr --icsv --opprint sort -nr units sales.csv
    apk add python3
    alpine python3 report.py                          # CPython itself, not Pyodide
    apk add gcc musl-dev
    alpine gcc hello.c -o hello && alpine ./hello     # compile and run C
    apk add ffmpeg
    alpine ffmpeg -f lavfi -i sine=frequency=440:duration=1 tone.wav
    alpine                                            # a shell in Alpine; exit to leave

## Commands Lifo doesn't have

    export LIFO_LINUX=alpine
    figlet Lifo                                       # installed from Alpine on first use

What apk installs stays in this browser for every box on this site;
alpine --reset throws it away.
`;

export default function AlpineExample() {
  return (
    <LinuxPackagesPanel
      title="Alpine (apk)"
      dir="/home/user/alpine"
      readme={README}
      splitId="pg-alpine-split"
      subtitle={
        <>
          Alpine Linux with <code>apk</code>, in a Linux kernel compiled to WebAssembly, on this folder&apos;s files. Try{' '}
          <code>apk add python3</code> then <code>alpine python3 report.py</code>, or compile C with <code>apk add gcc musl-dev</code>;
          README.md lists more. The first command loads the kernel (about 12 MB) and the image (about 4 MB).
        </>
      }
    />
  );
}
