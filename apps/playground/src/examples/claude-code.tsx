import { ProjectExample } from '@/examples/project-example';
import mockApi from '@/data/templates/claude-mock-api.mjs?raw';

const DIR = '/home/user/project';

const files: Record<string, string> = {
  // Onboarding done: its first step checks api.anthropic.com/api/hello, which a browser can't
  // read (no CORS headers). Claude Code still asks about the API key and folder trust.
  '/home/user/.claude.json': JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark' }, null, 2) + '\n',
  [`${DIR}/mock-api.mjs`]: mockApi,
  [`${DIR}/README.md`]: `# Claude Code in a Lifo box

With your API key:

    npm i -g @anthropic-ai/claude-code@2.1.112
    export ANTHROPIC_API_KEY=sk-ant-...
    claude

Without a key, against a stand-in API that asks Claude Code to run one command:

    node mock-api.mjs &
    ANTHROPIC_BASE_URL=http://127.0.0.1:4517 ANTHROPIC_API_KEY=sk-ant-mock claude
`,
};

export default function ClaudeCodeExample() {
  return (
    <ProjectExample
      title="Claude Code"
      subtitle={
        <>
          Anthropic&apos;s coding agent in a box: <code>npm i -g @anthropic-ai/claude-code@2.1.112</code>{' '}
          (its last JavaScript release; later ones are native binaries), set{' '}
          <code>ANTHROPIC_API_KEY</code>, then <code>claude</code>. The TUI, its Bash tool and file
          edits all run in your browser. No key? <code>node mock-api.mjs &amp;</code> starts a
          stand-in API (see README.md).
        </>
      }
      files={files}
      cwd={DIR}
      env={{
        // The API answers a browser only with this header; Claude Code adds custom headers from here.
        ANTHROPIC_CUSTOM_HEADERS: 'anthropic-dangerous-direct-browser-access: true',
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        // The fullscreen renderer (alternate screen, clears it on start), as most people get it:
        // its default comes from a remote flag, which turning off non-essential traffic skips.
        CLAUDE_CODE_NO_FLICKER: '1',
      }}
    />
  );
}
