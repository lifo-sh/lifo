// A stand-in for Anthropic's Messages API, so Claude Code can be tried in the playground without
// an API key: the first turn asks to run a Bash command, the next one (which carries the tool
// result) answers with what the command printed. Streams SSE like the real API.
// In the box: node mock-api.mjs &   then   ANTHROPIC_BASE_URL=http://127.0.0.1:4517 claude
// Also importable: export function mockHandler(req, res) for running inside a box.
import http from 'node:http';

const COMMAND = process.env.MOCK_COMMAND ?? 'echo hello-from-the-box && ls';

function sse(res, events) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': 'req_mock' });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  res.end();
}

function message(content, stopReason, model) {
  const id = 'msg_mock_' + Math.random().toString(36).slice(2, 10);
  const events = [['message_start', { message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }]];
  content.forEach((block, index) => {
    if (block.type === 'text') {
      events.push(['content_block_start', { index, content_block: { type: 'text', text: '' } }]);
      events.push(['content_block_delta', { index, delta: { type: 'text_delta', text: block.text } }]);
    } else {
      events.push(['content_block_start', { index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }]);
      events.push(['content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }]);
    }
    events.push(['content_block_stop', { index }]);
  });
  events.push(['message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 20 } }]);
  events.push(['message_stop', {}]);
  return events;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  return (content ?? []).map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? textOf(b.content) : '')).join('');
}

export function mockHandler(req, res, log = (...a) => console.log(...a)) {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    let json = null;
    try { json = body ? JSON.parse(body) : null; } catch {}
    if (!url.pathname.endsWith('/v1/messages')) {
      log(`[mock] ${req.method} ${url.pathname} -> 404`);
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'mock' } }));
      return;
    }
    const msgs = json?.messages ?? [];
    const last = msgs[msgs.length - 1];
    const toolResult = Array.isArray(last?.content) ? last.content.find((b) => b.type === 'tool_result') : null;
    const hasBash = (json?.tools ?? []).some((t) => t.name === 'Bash');
    const model = json?.model ?? 'claude-mock';
    log(`[mock] POST ${url.pathname} model=${model} stream=${!!json?.stream} msgs=${msgs.length} tools=${(json?.tools ?? []).length} last=${JSON.stringify(textOf(last?.content)).slice(0, 120)}`);
    let content;
    let stop = 'end_turn';
    if (toolResult) content = [{ type: 'text', text: `The command printed: ${textOf(toolResult.content).trim().replace(/\s+/g, ' ').slice(0, 200)}` }];
    else if (hasBash) { content = [{ type: 'tool_use', id: 'toolu_mock_' + msgs.length, name: 'Bash', input: { command: COMMAND, description: 'Run a command in the box' } }]; stop = 'tool_use'; }
    else content = [{ type: 'text', text: 'mock title' }];
    if (json?.stream) return sse(res, message(content, stop, model));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_mock', type: 'message', role: 'assistant', model, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20 } }));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 4517);
  http.createServer((req, res) => mockHandler(req, res)).listen(port, '127.0.0.1', () => console.log(`[mock] listening on ${port}`));
}
