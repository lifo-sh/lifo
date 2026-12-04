import { ProjectExample } from '@/examples/project-example';
import { qrCodesFiles } from '@/data/templates/linux-apps';

export default function NixExample() {
  return (
    <ProjectExample
      title="Nix: a QR code service"
      subtitle={
        <>
          A Node.js server in the box that draws QR codes with <code>qrencode</code> from nixpkgs, fetched from cache.nixos.org
          (its signature checked) and run in a Linux kernel compiled to WebAssembly. Run <code>node server.js</code> and type
          anything into the preview. README.md has more to try.
        </>
      }
      files={qrCodesFiles('/home/user/qr-codes')}
      cwd="/home/user/qr-codes"
      previewPort={3000}
      pkgs={['git', 'linux']}
    />
  );
}
