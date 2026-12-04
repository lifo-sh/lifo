import { ProjectExample } from '@/examples/project-example';
import { toneStudioFiles } from '@/data/templates/linux-apps';

export default function AlpineExample() {
  return (
    <ProjectExample
      title="Alpine (apk): a tone studio"
      subtitle={
        <>
          A Node.js server in the box that makes sounds with <code>ffmpeg</code> from Alpine Linux, running in a Linux kernel
          compiled to WebAssembly on the box&apos;s files. Run <code>node server.js</code>: it installs ffmpeg with{' '}
          <code>apk add</code> on first start (the kernel and packages download then), and the preview plays each tone and shows
          its waveform. README.md has more to try.
        </>
      }
      files={toneStudioFiles('/home/user/tone-studio')}
      cwd="/home/user/tone-studio"
      previewPort={3000}
      pkgs={['git', 'linux']}
    />
  );
}
