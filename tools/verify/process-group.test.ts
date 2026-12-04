import { afterEach, expect, it, vi } from 'vitest';
import { signalProcessGroup } from './process-group.mjs';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const denied = Object.assign(new Error('signal denied'), { code: 'EPERM' });
const probeDenied = Object.assign(new Error('group presence could not be probed'), { code: 'EPERM' });
const missing = Object.assign(new Error('group missing'), { code: 'ESRCH' });

afterEach(() => {
	Object.defineProperty(process, 'platform', platform);
	vi.useRealTimers();
	vi.restoreAllMocks();
});

it('confirms group disappearance without sending another terminating signal', async () => {
	Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
	vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
	const kill = vi.spyOn(process, 'kill')
		.mockImplementationOnce(() => { throw denied; })
		.mockImplementationOnce(() => { throw probeDenied; })
		.mockReturnValueOnce(true)
		.mockImplementationOnce(() => { throw missing; });
	const result = signalProcessGroup(42, 'SIGTERM', performance.now() + 20);
	await vi.advanceTimersByTimeAsync(20);
	await expect(result).resolves.toBe(true);
	expect(kill.mock.calls).toEqual([[-42, 'SIGTERM'], [-42, 0], [-42, 0], [-42, 0]]);
});

it.each([['signalable', true], ['not observable', false]] as const)('keeps the original denial when the group is %s at the deadline', async (_state, signalable) => {
	Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
	vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
	const kill = vi.spyOn(process, 'kill')
		.mockImplementationOnce(() => { throw denied; })
		.mockImplementation(() => {
			if (signalable) return true;
			throw probeDenied;
		});
	const rejection = expect(signalProcessGroup(42, 'SIGKILL', performance.now() + 15)).rejects.toBe(denied);
	await vi.advanceTimersByTimeAsync(15);
	await rejection;
	expect(kill.mock.calls).toEqual([[-42, 'SIGKILL'], [-42, 0], [-42, 0], [-42, 0]]);
	expect(vi.getTimerCount()).toBe(0);
});

it('propagates an unexpected signal-zero error', async () => {
	Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
	const failure = Object.assign(new Error('invalid group probe'), { code: 'EINVAL' });
	const kill = vi.spyOn(process, 'kill')
		.mockImplementationOnce(() => { throw denied; })
		.mockImplementationOnce(() => { throw failure; });
	await expect(signalProcessGroup(42, 'SIGTERM', performance.now() + 100)).rejects.toBe(failure);
	expect(kill.mock.calls).toEqual([[-42, 'SIGTERM'], [-42, 0]]);
});

it.each([['darwin', true], ['linux', false]] as const)('handles direct ESRCH using the %s policy', async (host, gone) => {
	Object.defineProperty(process, 'platform', { ...platform, value: host });
	const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => { throw missing; });
	await expect(signalProcessGroup(42, 'SIGTERM', performance.now())).resolves.toBe(gone);
	expect(kill.mock.calls).toEqual([[-42, 'SIGTERM']]);
});

it('keeps non-Darwin EPERM handling immediate', async () => {
	Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
	const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => { throw denied; });
	await expect(signalProcessGroup(42, 'SIGTERM', performance.now() + 100)).rejects.toBe(denied);
	expect(kill.mock.calls).toEqual([[-42, 'SIGTERM']]);
});
