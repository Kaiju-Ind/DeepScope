// @ts-check

/**
 * Signal a group created by the caller's detached spawn. On Darwin, a group
 * can briefly contain only exiting processes and reject even signal zero.
 * Confirm the group is gone before treating EPERM as completed cleanup.
 *
 * @param {number} pid The owned group leader's PID.
 * @param {NodeJS.Signals} signal The terminating signal.
 * @param {number} deadline The existing shutdown deadline from performance.now().
 * @returns {Promise<boolean>} Whether Darwin confirmed that no group remains.
 */
export async function signalProcessGroup(pid: number, signal: NodeJS.Signals, deadline: number) {
	try {
		process.kill(-pid, signal);
		return false;
	} catch (error) {
		if (hasCode(error, 'ESRCH')) return process.platform === 'darwin';
		if (process.platform !== 'darwin' || !hasCode(error, 'EPERM')) throw error;

		while (true) {
			try {
				process.kill(-pid, 0);
			} catch (probeError) {
				if (hasCode(probeError, 'ESRCH')) return true;
				if (!hasCode(probeError, 'EPERM')) throw probeError;
			}

			const remaining = deadline - performance.now();
			if (!Number.isFinite(remaining) || remaining <= 0) throw error;
			await new Promise((resolve) => setTimeout(resolve, Math.min(10, remaining)));
		}
	}
}

/** @param {unknown} error @param {string} code */
function hasCode(error: unknown, code: string) {
	return error instanceof Error && 'code' in error && error.code === code;
}
