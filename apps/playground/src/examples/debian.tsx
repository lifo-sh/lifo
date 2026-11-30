import { ProjectExample } from '@/examples/project-example';
import { shopReportFiles } from '@/data/templates/linux-apps';

export default function DebianExample() {
  return (
    <ProjectExample
      title="Debian (apt): a shop report"
      subtitle={
        <>
          A Node.js server in the box that reads and writes a SQLite database with <code>sqlite3</code> from Debian, running in a
          Linux kernel compiled to WebAssembly on the box&apos;s <code>shop.db</code>. Run <code>node server.js</code>: it installs
          sqlite3 with <code>apt</code> on first start and creates the database; add orders in the preview. README.md has more to try.
        </>
      }
      files={shopReportFiles('/home/user/shop-report')}
      cwd="/home/user/shop-report"
      previewPort={3000}
      pkgs={['git', 'linux']}
    />
  );
}
