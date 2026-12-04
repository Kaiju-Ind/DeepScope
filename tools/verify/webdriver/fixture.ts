import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDriver } from './driver.mjs';

/** Native protocol fixtures expose real socket, log and process lifetimes. */
export class DriverFixture {
	/** A successful launch is retained before assertions so failure cannot orphan it. */
	driver?: Awaited<ReturnType<typeof startDriver>>;
	/** Paths belong to one test; the driver owner controls its process and open log. */
	private constructor(readonly directory: string, readonly command: string, readonly port: number) {}

	/** Create a small executable that accepts the actual Firefox/Safari driver arguments. */
	static async create(mode = 'normal'): Promise<DriverFixture> {
		const directory = await mkdtemp(join(tmpdir(), 'deepscope-webdriver-fixture-'));
		try {
			const command = join(directory, 'driver.mjs');
			await writeFile(command, `#!${process.execPath}
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const mode = ${JSON.stringify(mode)};
const directory = ${JSON.stringify(directory)};
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
writeFileSync(directory + '/pid', String(process.pid));
let statusCount = 0;
const safariPages = mode.startsWith('safari-');
const urls = new Map([['main', 'about:blank']]);
let selected = 'main';
let nextHandle = 0;
let scriptTimeout = 30000;
if (mode === 'safari-manual-visible') urls.set('control', 'safari-web-extension://FIXTURE/options.html');
let child;
if (mode === 'child') {
  child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  process.on('SIGTERM', () => child.exitCode !== null || child.signalCode !== null ? process.exit(0) : child.once('close', () => process.exit(0)));
}
if (mode === 'ignore-term') process.on('SIGTERM', () => {});
if (mode !== 'ignore-term' && mode !== 'child') process.on('SIGTERM', function stop() {
  appendFileSync(directory + '/requests', 'SIGNAL SIGTERM\\n');
  process.off('SIGTERM', stop); process.kill(process.pid, 'SIGTERM');
});
if (mode === 'signal-exit') process.kill(process.pid, 'SIGTERM');
if (mode === 'split-output') {
  process.stdout.end('stdout finished\\n');
  setTimeout(() => process.stderr.write('late stderr preserved\\n'), 100);
}
if (mode === 'exit') process.stderr.write('x'.repeat(20000) + 'driver launch rejected', () => process.exit(7));
else createServer(async (request, response) => {
  appendFileSync(directory + '/requests', request.method + ' ' + request.url + '\\n');
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
  const send = (value, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify({ value })); };
  if (request.url === '/status') {
    if (mode === 'stall-startup') { response.writeHead(200); response.write('{'); }
    else send(mode === 'missing-readiness' ? {} : { ready: mode !== 'not-ready' && (mode !== 'delayed-ready' || ++statusCount > 2), message: 'fixture readiness' });
  } else if (request.url === '/session') {
    if (mode === 'session-stall') { response.writeHead(200); response.write('{'); }
    else if (mode === 'session-failure') send({ error: 'session not created', message: 'fixture session rejected' }, 500);
    else if (mode === 'automation-off') send({ error: 'session not created', message: 'Please allow remote automation' }, 500);
    else if (mode === 'missing-id') send({ capabilities: {} });
    else if (mode === 'empty-id') send({ sessionId: '', capabilities: {} });
    else if (mode.startsWith('missing-capabilities')) send({ sessionId: 'fixture' });
    else send({ sessionId: mode === 'encoded-id' ? 'session/with spaces' : 'fixture', capabilities: { browserName: 'fixture' } });
  } else if (request.url === '/fixture/hang-body' || request.url === '/fixture/die') {
    response.writeHead(200); response.write('{'); process.stderr.write('body left open\\n');
    if (request.url.endsWith('/die')) setTimeout(() => process.exit(9), 25);
  } else if (request.url === '/fixture/hang-headers') {
    process.stderr.write('headers left open\\n');
  } else if (request.url === '/fixture/invalid-json') {
    response.writeHead(200); response.end('{bad JSON');
  } else if (request.url === '/fixture/missing-value') {
    response.writeHead(200); response.end('{}');
  } else if (request.url === '/fixture/application-error') {
    send({ error: 'application value', message: 'successful script result' });
  } else if (request.url === '/fixture/error') {
    send({ error: 'invalid argument', message: 'fixture protocol rejection' }, 400);
  } else if (request.url === '/fixture/child') {
    send({ pid: child?.pid });
  } else if (request.url.endsWith('/timeouts') && (mode === 'timeout-failure' || body.script === 1)) {
    send({ error: 'invalid argument', message: 'fixture timeouts rejected' }, 400);
  } else if (request.url.endsWith('/timeouts') && mode === 'copy-failure') {
    rmSync(directory + '/extension', { recursive: true, force: true }); send(null);
  } else if (request.url.endsWith('/timeouts') && mode === 'timeout-stall') {
    response.writeHead(200); response.write('{');
  } else if (safariPages && request.url.endsWith('/timeouts')) {
    scriptTimeout = body.script ?? scriptTimeout;
    appendFileSync(directory + '/requests', 'SCRIPT TIMEOUT ' + scriptTimeout + '\\n');
    send(null);
  } else if (safariPages && request.url.endsWith('/webextension') && request.method === 'POST') {
    if (mode === 'safari-install-ambiguous') {
      send({ error: 'unknown error', message: 'fixture install receipt lost' }, 500);
    } else {
      const probe = readFileSync(body.path + '/verify-probe-bg.js', 'utf8').match(/verify-probe=([a-f0-9-]+)/)[1];
      urls.set('decoy', 'safari-web-extension://OTHER/options.html?verify-probe=old-install');
      urls.set('control', 'safari-web-extension://FIXTURE/options.html?verify-probe=' + probe);
      send({ id: 'fixture-extension' });
    }
  } else if (safariPages && request.url.endsWith('/window/handles')) {
    send([...urls.keys()]);
  } else if (safariPages && request.url.endsWith('/window/new')) {
    const handle = 'new-' + ++nextHandle;
    urls.set(handle, 'about:blank');
    send({ handle, type: body.type });
  } else if (safariPages && request.url.endsWith('/window')) {
    if (request.method === 'POST') { selected = body.handle; send(null); }
    else send(selected);
  } else if (safariPages && request.url.endsWith('/url')) {
    if (request.method === 'POST') { urls.set(selected, body.url); send(null); }
    else send(urls.get(selected));
  } else if (safariPages && request.url.endsWith('/execute/async')) {
    if (selected !== 'control') send({ ok: false, e: 'wrong control handle' });
    else if (body.script.includes('browser.tabs.query')) {
      appendFileSync(directory + '/requests', 'FIXTURE TAB QUERY ' + scriptTimeout + '\\n');
      if (mode === 'safari-discovery-timeout') send({ error: 'script timeout', message: 'fixture tab query reached the remote deadline' }, 500);
      else {
        const wpUrl = urls.get('main');
        const foreign = new URL(wpUrl);
        foreign.port = foreign.port === '65535' ? '65534' : String(Number(foreign.port) + 1);
        const tabs = [
          { url: foreign.href, id: 701, windowId: 7 },
          { url: wpUrl + '#other', id: 702, windowId: 7 },
          ...[...urls.values()].map((url, id) => ({ url, id, windowId: 1 })).filter(({ url }) =>
            !(mode === 'safari-discovery-missing-wp' && url === wpUrl) &&
            !(mode === 'safari-discovery-missing-spa' && url.endsWith('/spa.html'))),
          ...(mode === 'safari-discovery-missing-wp' ? [] : [{ url: wpUrl, id: 703, windowId: 7 }]),
        ];
        const patterns = [];
        const browser = { tabs: { async query({ url: pattern }) {
          patterns.push(pattern);
          if (!pattern) return tabs;
          const target = new URL(pattern);
          return tabs.filter((tab) => {
            const url = new URL(tab.url);
            return url.protocol === target.protocol && url.hostname === target.hostname &&
              url.pathname === target.pathname && url.search === target.search;
          });
        } } };
        const value = await new Promise((done) => {
          runInNewContext('(function () {' + body.script + '\\n})(...args, done)', { args: body.args, browser, done, URL });
        });
        appendFileSync(directory + '/requests', 'FIXTURE URL QUERIES ' + JSON.stringify(patterns) + '\\n');
        appendFileSync(directory + '/requests', 'FIXTURE TAB RECEIPT ' + JSON.stringify(value.v) + '\\n');
        send(value);
      }
    } else send({ ok: true, v: {} });
  } else if (request.url.endsWith('/window') && mode.startsWith('scenario-')) {
    send({ error: 'no such window', message: 'fixture scenario rejected' }, 404);
  } else if (request.method === 'DELETE' && request.url === '/session/fixture') {
    if (mode.endsWith('quit-error')) send({ error: 'unknown error', message: 'fixture quit rejected' }, 500);
    else if (mode === 'quit-absent') send({ error: 'invalid session id', message: 'session already closed' }, 404);
    else if (mode.endsWith('quit-stall')) { response.writeHead(200); response.write('{'); }
    else send(null);
  } else if (typeof body?.script === 'string' && body.script.startsWith('delay:')) {
    setTimeout(() => send('delayed script'), Number(body.script.slice(6)));
  } else if (request.url.endsWith('/url') && request.method === 'POST') {
    setTimeout(() => send(null), Number(new URL(body.url).searchParams.get('delay') ?? 0));
  } else if (request.url.endsWith('/window/new')) {
    send({ handle: 'new-context', type: body.type });
  } else if (request.url.endsWith('/window')) {
    send('main');
  } else {
    send(null);
  }
}).listen(port, '127.0.0.1');
`);
			await chmod(command, 0o755);
			const probe = createServer();
			await new Promise<void>((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
			const address = probe.address();
			await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
			if (!address || typeof address === 'string') throw new Error('No fixture port was assigned.');
			return new DriverFixture(directory, command, address.port);
		} catch (error) {
			await rm(directory, { recursive: true, force: true });
			throw error;
		}
	}

	/** Start through the real owner with short test budgets, retaining cleanup before assertions. */
	async start(options: Partial<Parameters<typeof startDriver>[2]> = {}): Promise<Awaited<ReturnType<typeof startDriver>>> {
		this.driver = await startDriver(this.command, ['--port', String(this.port)], {
			port: this.port, logPath: join(this.directory, 'driver.log'),
			startupTimeoutMs: 2_000, requestTimeoutMs: 100, shutdownTimeoutMs: 150, ...options,
		});
		return this.driver;
	}

	/** Stop the owned process before removing evidence created by the test. */
	async close(): Promise<void> {
		try { await this.driver?.close(); }
		finally { await rm(this.directory, { recursive: true, force: true }); }
	}
}
