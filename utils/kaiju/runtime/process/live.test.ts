/**
 * `posix-descendants` stops a descendant that left its parent's process group, as a Playwright browser does.
 * Linux only: it needs `setsid` and `ps`.
 * @module
 */
import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import nodeProcess from 'node:process';
import * as context from '@kaiju-ind/context';
import * as lifecycle from '@kaiju-ind/worker/process';
import * as deno from '../deno/process.ts';
import * as node from '../node/process.ts';
import * as table from './table.ts';

const linux = nodeProcess.platform === 'linux' && existsSync('/usr/bin/setsid');

/** Process group of one process, read with ps so the test runs under narrow Deno permissions. */
function group(pid: number): number {
	return Number(new TextDecoder().decode(spawnSync('ps', ['-o', 'pgid=', '-p', String(pid)]).stdout).trim());
}

async function gone(pid: number, start: string, ms: number): Promise<boolean> {
	const deadline = performance.now() + ms;
	while (performance.now() < deadline) {
		const current = table.row(pid);
		if (current === undefined || current.start !== start || current.zombie) return true;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	return false;
}

describe('posix-descendants on a live tree', { skip: !linux }, () => {
	it('stops a descendant that started its own process group', async () => {
		const adapter = typeof Deno === 'undefined' ? node.create({ refreshMs: 20 }) : deno.create({ refreshMs: 20 });
		expect(adapter.trees).toContain('posix-descendants');
		await using ctx = context.create({ id: 'descendants-live' });
		const child = await lifecycle.start(ctx, adapter, {
			command: 'sh',
			arguments: ['-c', 'setsid sleep 30 & echo $!; exec sleep 30'],
			tree: 'posix-descendants',
			stdout: { type: 'stream' },
			stderr: { type: 'discard' },
			shutdown: { graceMs: 500, forceMs: 2_000 },
		});
		const reader = child.stdout!.getReader();
		const decoder = new TextDecoder();
		let text = '';
		while (!text.includes('\n')) {
			const { value, done } = await reader.read();
			if (done) break;
			text += decoder.decode(value, { stream: true });
		}
		const pid = Number(text.trim());
		const start = table.row(pid)?.start;
		expect(start).toBeDefined();
		// The descendant left the child's group, so a process-group stop would miss it.
		expect(group(pid)).not.toBe(group(child.pid));
		// Let one scan record it before the stop.
		await new Promise((resolve) => setTimeout(resolve, 100));
		await child.stop('descendants test');
		expect(await gone(pid, start!, 3_000)).toBe(true);
		reader.releaseLock();
	});
});
