// A Transform emits 'finish' before its readable side ends, and finished()/pipeline() call back
// with no error on success, as in Node. webpack's pack cache writes through
// pipeline(gzip, file, reject) and resolves on gzip's 'finish': with the old order, pipeline's
// callback ran first and rejected with null ("Caching failed for pack: null").
// Each stream keeps its own log: how separate streams interleave depends on when zlib's work
// completes, in Node as here, so only the order within each one is checked.
import { describe, it, expect } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';

const SCRIPT = `
const zlib = require('zlib'); const fs = require('fs'); const { pipeline, finished, PassThrough } = require('stream');
const log = [], other = [];
const gz = zlib.createGzip(); const file = fs.createWriteStream('/home/user/out.gz');
gz.on('finish', () => log.push('gz finish')); gz.on('end', () => log.push('gz end'));
file.on('finish', () => log.push('file finish'));
pipeline(gz, file, (err) => log.push('pipeline ' + err));
gz.end('hello '.repeat(1000));
const t = new PassThrough();
finished(t, function () { other.push('finished args ' + arguments.length); });
t.resume(); t.end('x');
// webpack's FileMiddleware: resolve on the compressor's 'finish', reject from pipeline's callback.
const gz2 = zlib.createGzip(); const file2 = fs.createWriteStream('/home/user/pack.gz_');
new Promise((resolve, reject) => { pipeline(gz2, file2, reject); gz2.on('finish', () => resolve()); gz2.end('pack'); })
  .then(() => other.push('pack stored'), (e) => other.push('pack failed: ' + e));
setTimeout(() => console.log(log.join(' | ') + ' | ' + other.sort().join(' | ') + ' | ' + zlib.gunzipSync(fs.readFileSync('/home/user/out.gz')).length), 100);
`;

describe('stream finish order', () => {
	it("is Node's: a Transform's 'finish' before its 'end', callbacks without an error", async () => {
		const box = await Sandbox.create({ persist: false });
		await box.fs.writeFile('/home/user/order.js', SCRIPT);
		const r = await box.commands.run('node order.js');
		expect(r.stderr).toBe('');
		expect(r.stdout).toBe('gz finish | gz end | file finish | pipeline undefined | finished args 0 | pack stored | 6000\n');
	});
});
