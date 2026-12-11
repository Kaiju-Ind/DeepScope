import { expect, it, vi } from 'vitest';
import { createHarness, runScenarios } from './scenarios.ts';
import type { Context } from './types.ts';

/** Defaults keep each fixture focused on the scenario behavior it overrides. */
const fixtureContext: Context = { origin: 'http://fixture', installedAt: 0, idleMs: 0, stressRounds: 0, stress: {}, want: () => false, hooks: {} };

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
			return { events: [], names: [] };
		},
		record,
	};
	const scenario = runScenarios(session, { ...createHarness(async () => undefined), ...harness }, { ...fixtureContext,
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
    await runScenarios(undefined, { ...createHarness(async () => undefined), ...harness }, { ...fixtureContext,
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

const fixtureOrigin = 'http://fixture';
const spaUrl = fixtureOrigin + '/spa.html';
const pushedUrl = spaUrl + '?route=2';

const inactive = {
	url: spaUrl,
	snapshotUrl: null as string | null,
	names: [] as string[],
	badge: '',
	active: false,
	status: 'complete',
	events: [],
};
const activated = {
	url: spaUrl,
	snapshotUrl: spaUrl,
	names: ['Docusaurus'],
	badge: '1',
	active: true,
	status: 'complete',
	events: [],
};
const pushed = { ...activated, url: pushedUrl, snapshotUrl: pushedUrl };

async function runTabFixture(
	scenarios: string[],
	{
		hidden = inactive,
		initial = { state: activated, timedOut: false },
		recovered = { state: pushed, timedOut: false },
	} = {},
) {
	const harness = {
		ext: vi.fn().mockResolvedValueOnce({ id: 17 }).mockResolvedValue(undefined),
		tabState: vi.fn().mockResolvedValueOnce(hidden).mockResolvedValue(activated),
		waitForResults: vi.fn().mockResolvedValueOnce(initial).mockResolvedValue(recovered),
		record: vi.fn(),
	};
	await runScenarios(undefined, { ...createHarness(async () => undefined), ...harness }, { ...fixtureContext,
		origin: fixtureOrigin,
		want: (name: string) => scenarios.includes(name),
		wpTab: { id: 42, windowId: 1 },
		hooks: {},
	});
	return harness;
}

it.each([
	['published a result while inactive', { ...inactive, snapshotUrl: spaUrl, names: ['Docusaurus'] }],
	['left a badge while inactive', { ...inactive, badge: '1' }],
	['never finished loading', { ...inactive, status: 'loading' }],
] as const)('fails the background-tab oracle if the tab %s', async (_label, hidden) => {
	const evidence = await runTabFixture(['background-tab'], { hidden: { ...hidden, names: [...hidden.names] } });
	expect(evidence.record).toHaveBeenCalledWith('background-tab-load (no scan expected until active)', false, expect.anything());
	expect(evidence.record).toHaveBeenCalledWith('background-tab-then-activated', true, expect.anything());
});

it('runs the selected SPA scenario without requiring the background-tab scenario', async () => {
	const evidence = await runTabFixture(['spa']);
	expect(evidence.record.mock.calls).toEqual([
		['spa-pushState', true, expect.objectContaining({ url: pushedUrl, timedOut: false })],
	]);
	expect(evidence.ext.mock.calls).toHaveLength(3);
	expect(evidence.ext).toHaveBeenLastCalledWith(expect.stringContaining('window.go'), 17);
	expect(evidence.waitForResults).toHaveBeenLastCalledWith(17, expect.any(Number), expect.objectContaining({
		url: pushedUrl,
		expect: ['Docusaurus'],
	}));
});

it.each([
	['the post-navigation scan timed out', { state: pushed, timedOut: true }],
	['only a stale snapshot remained', { state: { ...pushed, snapshotUrl: spaUrl }, timedOut: false }],
	['a different query string received the scan', { state: { ...pushed, url: spaUrl + '?route=20', snapshotUrl: spaUrl + '?route=20' }, timedOut: false }],
] as const)('fails the SPA oracle when %s', async (_label, recovered) => {
	const evidence = await runTabFixture(['background-tab', 'spa'], { recovered });
	expect(evidence.record).toHaveBeenCalledWith('background-tab-load (no scan expected until active)', true, expect.anything());
	expect(evidence.record).toHaveBeenCalledWith('spa-pushState', false, expect.anything());
});

it('reports a missed prerequisite scan without claiming an SPA recovery', async () => {
	const evidence = await runTabFixture(['spa'], { initial: { state: activated, timedOut: true } });
	expect(evidence.record).toHaveBeenCalledWith('spa-pushState', false, expect.objectContaining({
		phase: 'scan-before-navigation',
	}));
	expect(evidence.ext).toHaveBeenCalledTimes(2);
});

it.each([
	['the default matrix', false, null],
	['an explicit close-mid-scan request', true, false],
] as const)('reports missing active matcher evidence for %s', async (_label, explicit, pass) => {
	const ext = vi.fn().mockResolvedValueOnce({ id: 17 }).mockResolvedValueOnce(undefined)
		.mockResolvedValueOnce([]).mockResolvedValueOnce(undefined);
	const record = vi.fn();
	const tabState = vi.fn().mockResolvedValue({ events: [] });

	await runScenarios(undefined, { ...createHarness(async () => undefined), ...{ ext, record, tabState } }, { ...fixtureContext,
		origin: fixtureOrigin,
		wpTab: { id: 42, windowId: 1 },
		want: (name: string) => name === 'close-mid-scan',
		closeMidScanRequired: explicit,
		hooks: {},
	});

	expect(record).toHaveBeenCalledExactlyOnceWith('close-tab-mid-scan', pass, {
		outcome: 'inconclusive',
		reason: 'active-matcher-witness-unavailable',
	});
	expect(ext).not.toHaveBeenCalled();
	expect(tabState).not.toHaveBeenCalled();
});
