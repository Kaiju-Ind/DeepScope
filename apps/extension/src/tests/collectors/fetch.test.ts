import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { setImmediate, setTimeout } from 'node:timers/promises';

import { expect, it, vi } from 'vitest';

import { collectResponseHeaders, fetchBoundedTextSignals } from '../../lib/collectors/background/fetch.ts';

async function withServer(handler: RequestListener, test: (origin: string) => Promise<void>): Promise<void> {
	const server = createServer(handler);
	try {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Expected a TCP address for the collector fixture.');
		await test(`http://127.0.0.1:${address.port}`);
	} finally {
		server.closeAllConnections();
		await server[Symbol.asyncDispose]();
	}
}

async function before<T>(pending: Promise<T>, budgetMs: number, message: string): Promise<T> {
	const timer = new AbortController();
	try {
		return await Promise.race([
			pending,
			setTimeout(budgetMs, undefined, { signal: timer.signal }).then(() => { throw new Error(message); }),
		]);
	} finally {
		timer.abort();
	}
}

function stalledAsset() {
	const closed = Promise.withResolvers<void>();
	const handler: RequestListener = (_request, response) => {
		response.once('close', () => closed.resolve());
		response.writeHead(200, { 'Content-Type': 'text/plain' });
		response.write('js');
		// The server leaves the body open until the client ends the request.
	};
	return { handler, closed: closed.promise };
}

it('closes a stalled asset body when its passive fetch budget expires', async () => {
	const asset = stalledAsset();
	await withServer(asset.handler, async (origin) => {
		const observed = fetchBoundedTextSignals([`${origin}/stalled.js`], origin, 1, 100, 100);
		const [signals] = await before(Promise.all([observed, asset.closed]), 2_500,
			'The stalled asset stayed open after the passive fetch deadline.');
		expect(signals).toEqual([]);
	});
});

it('closes a stalled asset body promptly when its document is retired', async () => {
	const asset = stalledAsset();
	const headers = Promise.withResolvers<void>();
	const nativeFetch = globalThis.fetch;
	const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
		const response = await nativeFetch(...args);
		headers.resolve();
		return response;
	});
	try {
		await withServer(asset.handler, async (origin) => {
			const document = new AbortController();
			const observed = fetchBoundedTextSignals([`${origin}/stalled.js`], origin, 1, 100, 100, document.signal);
			await before(headers.promise, 1_500, 'The loopback response did not send headers.');
			// Let the collector start waiting for more body bytes before retiring the document.
			await setImmediate();
			document.abort();
			const [signals] = await before(Promise.all([observed, asset.closed]), 800,
				'The stalled asset stayed open after the document was retired.');
			expect(signals).toEqual([]);
		});
	} finally {
		fetch.mockRestore();
	}
});

it('keeps healthy truncated results in candidate order beside a stalled asset', async () => {
	const asset = stalledAsset();
	await withServer((request, response) => {
		if (request.url === '/stalled.js') return asset.handler(request, response);
		response.end(request.url === '/a.js' ? 'alpha-more' : 'beta-more');
	}, async (origin) => {
		const candidates = ['a.js', 'stalled.js', 'b.js'].map((name) => `${origin}/${name}`);
		const observed = fetchBoundedTextSignals(candidates, origin, 3, 5, 8);
		const [signals] = await before(Promise.all([observed, asset.closed]), 2_500,
			'The stalled asset prevented healthy signals from finishing.');
		expect(signals).toEqual(['alpha', 'bet']);
	});
});

it('stops launching asset windows after the distinct text fills the shared budget', async () => {
	const bodies = ['abc', 'abc', 'def', 'ghi', 'jkl', 'mno', 'pqr', 'stu', 'vwx', 'yz0', '123', '456'];
	const requested: string[] = [];
	await withServer((request, response) => {
		const path = request.url ?? '';
		requested.push(path);
		const index = Number(path.slice(1, -3));
		response.end(bodies[index]);
	}, async (origin) => {
		const paths = bodies.map((_body, index) => `/${index}.js`);
		const urls = paths.map((path) => origin + path);
		const signals = await fetchBoundedTextSignals(urls, origin, urls.length, 3, 19);
		expect(signals).toEqual(['abc', 'def', 'ghi', 'jkl', 'mno', 'pqr', 's']);
		expect(requested.toSorted(), 'only the first two request windows were needed').toEqual(paths.slice(0, 8).toSorted());
	});
});

it('collects direct same-origin text and headers without contacting a redirect destination', async () => {
	const destinationRequests: string[] = [];
	await withServer((request, response) => {
		destinationRequests.push(request.method ?? '');
		response.setHeader('x-fixture-evidence', 'other origin');
		response.end('other origin');
	}, async (destination) => {
		await withServer((request, response) => {
			if (request.url === '/redirect') {
				response.writeHead(302, { Location: destination + '/evidence' }).end();
				return;
			}
			response.setHeader('x-fixture-evidence', 'direct');
			response.end('direct');
		}, async (origin) => {
			const text = await fetchBoundedTextSignals([`${origin}/redirect`, `${origin}/direct`], origin, 2, 100, 200);
			const redirectedHeaders = await collectResponseHeaders(`${origin}/redirect`);
			const directHeaders = await collectResponseHeaders(`${origin}/direct`);

			expect({ destinationRequests, text, redirectedHeaders }).toEqual({
				destinationRequests: [],
				text: ['direct'],
				redirectedHeaders: {},
			});
			expect(directHeaders['x-fixture-evidence']).toBe('direct');
		});
	});
});

it('omits same-origin redirects without requesting their next hop', async () => {
	const visited: string[] = [];
	await withServer((request, response) => {
		visited.push(request.url ?? '');
		if (request.url === '/redirect') {
			response.writeHead(302, { Location: '/next' }).end();
			return;
		}
		response.end('redirected text');
	}, async (origin) => {
		const text = await fetchBoundedTextSignals([`${origin}/redirect`], origin, 1, 100, 100);
		expect({ visited, text }).toEqual({ visited: ['/redirect'], text: [] });
	});
});
