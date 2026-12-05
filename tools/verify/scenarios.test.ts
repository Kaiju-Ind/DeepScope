import { expect, it, vi } from 'vitest';
import { runScenarios } from './scenarios.mjs';

vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }));

it('closes the page panel after its background query shifts focus to the control page', async () => {
	let selected = 'control';
	const closed: string[] = [];
	const record = vi.fn();
	const session = {
		async switchTo(handle: string) { selected = handle; },
		async exec() { return 'WordPress'; },
		async close() { closed.push(selected); },
	};
	const harness = {
		tabState: async () => {
			selected = 'control';
			return { events: [] };
		},
		record,
	};
	const scenario = runScenarios(session, harness, {
		want: (name: string) => name === 'panel-page',
		wpTab: { id: 42, windowId: 1 },
		hooks: {
			openExtensionTab: async () => 'panel',
			ensureControl: async () => { selected = 'control'; },
		},
	});

	await scenario;
	expect(record).toHaveBeenCalledWith('full-page-panel', true, expect.anything());
	expect(closed).toEqual(['panel']);
	expect(selected).toBe('control');
});

it.each([
  ['access was removed and the scan refused', true, false, '', 'PERMISSION_DENIED', 'http://fixture/wp.html?perm=1', true],
  ['removal was refused', false, false, '', 'PERMISSION_DENIED', 'http://fixture/wp.html?perm=1', false],
  ['access remained granted', true, true, '', 'PERMISSION_DENIED', 'http://fixture/wp.html?perm=1', false],
  ['the badge remained visible', true, false, '7', 'PERMISSION_DENIED', 'http://fixture/wp.html?perm=1', false],
  ['the wrong failure was reported', true, false, '', 'UNSUPPORTED_URL', 'http://fixture/wp.html?perm=1', false],
  ['the denied page received a result', true, false, '', 'PERMISSION_DENIED', 'http://fixture/wp.html?perm=0', false],
] as const)('qualifies permission revocation when %s', async (_label, removed, contains, badge, code, snapshotUrl, expected) => {
  let now = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 2_000);
  try {
    const allowed = {
      url: 'http://fixture/wp.html?perm=1',
      snapshotUrl: 'http://fixture/wp.html?perm=1',
      names: ['WordPress'],
      badge: '7',
      events: [],
    };
    const denied = {
      url: null,
      snapshotUrl,
      names: ['WordPress'],
      badge,
      events: [{ tabId: 42, surface: 'background', event: 'auto-scan-target-unavailable', code }],
    };
    const harness = {
      ext: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(removed)
        .mockResolvedValueOnce(contains).mockResolvedValueOnce(undefined),
      tabState: vi.fn().mockResolvedValue(denied),
      waitForResults: vi.fn().mockResolvedValue({ state: allowed }),
      record: vi.fn(),
    };
    await runScenarios({}, harness, {
      origin: 'http://fixture',
      want: (name: string) => name === 'permission-revoked',
      wpTab: { id: 42, windowId: 1 },
      hooks: {},
    });

    expect(harness.record).toHaveBeenCalledWith('host-permission-revoked', expected, expect.anything());
  } finally {
    clock.mockRestore();
  }
});
