/**
 * Characterisation of the four panel reset paths in `src/app/provider.tsx`.
 *
 * The provider clears page-owned state in four places: a tab switch
 * (`resetTab`), an unavailable tab (`resetUnavailableTab`), a stored-snapshot
 * miss (`showStoredAnalysis`) and the clear-data command (`clearStoredData`).
 * Each clears a different subset. These tests pin exactly which fields each
 * path clears and which it keeps, so the later split of the provider can merge
 * the blocks without changing what the panel shows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import type { AnalyzeVisibleTabOutput, VisibleTabIdentity } from "../../lib/messaging/index.ts";
import { usePanel, type PanelContextType } from "../../app/panel/context.ts";
import { PanelProvider } from "../../app/panel/provider.tsx";
import { makeAnalysis, makeDetection, makeDetectionReplayTrace } from "@deepscope/detection/testing/fixtures";
import type { DetectionSessionSnapshot } from '../../lib/storage/session.ts';
import { makeDetectionSessionSnapshot, makeObservationSession } from '../support/factories.ts';

const calls = vi.hoisted(() => ({
	log: vi.fn(), identity: vi.fn(), analyze: vi.fn(), history: vi.fn(), stop: vi.fn(), stored: vi.fn(),
	subscribe: vi.fn(), listen: vi.fn(), clear: vi.fn(), target: vi.fn(),
}));
vi.mock('comctx', () => ({ defineProxy: () => [undefined, () => ({
	getVisibleTabIdentity: calls.identity, analyzeVisibleTab: calls.analyze, getReplayTraceHistory: calls.history,
	getAnalysisStatus: async () => ({ ok: true, value: { trackedOrigins: 0, totalAnalyses: 0 } }),
	stopObservationSession: calls.stop, getObservationSessionState: vi.fn(),
})] }));
vi.mock('../../lib/diagnostics/logging.ts', () => ({ get: () => ({ debug: calls.log }) }));
vi.mock('../../lib/messaging/index.ts', () => ({ BACKGROUND_RPC_NAMESPACE: 'test', createBackgroundClientAdapter: () => ({}) }));
vi.mock("../../app/browser/tabs.ts", () => ({
	getWindowId: async () => 1, getTabTarget: calls.target, subscribeTabTargetChanges: calls.listen,
}));
vi.mock('../../lib/autostart/settings.ts', () => ({ DEFAULT_AUTO_SCAN_ENABLED: false, getAutoScanEnabled: async () => false }));
vi.mock('../../app/browser/stored.ts', async (importOriginal) => ({
	...await importOriginal<typeof import('../../app/browser/stored.ts')>(),
	getStoredAnalysis: calls.stored,
	subscribeToSnapshotRevisions: calls.subscribe,
}));
vi.mock('../../lib/persistence/index.ts', () => ({ browserDetectionPersistence: { clearStoredData: calls.clear } }));

function identity(tabId: number, url = `https://example.invalid/page-${tabId}`): VisibleTabIdentity {
	return { tabId, windowId: 1, frameId: 0, incognito: false, url, urlHash: url, originHash: 'origin', hostname: new URL(url).hostname };
}

/** A completed analysis with one result, so every cleared field starts non-empty. */
function command(target: VisibleTabIdentity): AnalyzeVisibleTabOutput {
	const analysis = makeAnalysis([makeDetection('react')], { url: target.url, hostname: target.hostname, analyzedAt: 100 });
	const replayTrace = makeDetectionReplayTrace({ resultCount: 1, analyzedAt: 100, target: { url: target.url, hostname: target.hostname } });
	return { analysis, snapshot: { status: 'miss', key: 'test' }, replayTrace, replayHistory: [replayTrace] };
}

/** Build a detector revision for the exact fixture tab and document. */
function detectorSnapshot(target: VisibleTabIdentity, technologyId: string, revision: number): DetectionSessionSnapshot {
	return makeDetectionSessionSnapshot({
		key: { tabId: target.tabId, frameId: target.frameId, documentId: 'document-1', originHash: target.originHash },
		urlHash: target.urlHash,
		analysis: makeAnalysis([makeDetection(technologyId)], { url: target.url, hostname: target.hostname, analyzedAt: revision }),
		source: 'background',
		status: 'complete',
		revision,
		updatedAt: revision,
	});
}

type SnapshotCallback = (snapshot: DetectionSessionSnapshot) => void;

type TabListener = { sync: (target: { tabId: number; windowId: number }) => void };
let dispose: (() => void) | undefined;

/** Mount the real provider with only browser and RPC edges replaced, and wait for the first result. */
async function mount(first: VisibleTabIdentity) {
	let current = first;
	let listener!: TabListener;
	let panel!: PanelContextType;
	calls.listen.mockImplementation((value: TabListener) => { listener = value; return () => {}; });
	calls.target.mockImplementation(async () => ({ tabId: current.tabId, windowId: current.windowId }));
	calls.subscribe.mockImplementation(() => vi.fn());
	calls.stored.mockResolvedValue(null);
	calls.history.mockResolvedValue({ ok: true, value: [] });
	calls.identity.mockImplementation(async () => ({ ok: true, value: current }));
	calls.analyze.mockImplementation(async () => ({ ok: true, value: command(current) }));
	createRoot((cleanup) => {
		dispose = cleanup;
		PanelProvider({ get children() {
			panel = usePanel();
			return null;
		} });
	});
	await vi.waitFor(() => expect(panel.analysis()?.url).toBe(first.url));
	expect(panel.latestReplaySummary()).not.toBeNull();
	expect(panel.replayHistory()).not.toEqual([]);
	return {
		panel,
		switchTo(next: VisibleTabIdentity) {
			current = next;
			listener.sync({ tabId: next.tabId, windowId: next.windowId });
		},
	};
}

/** Page-owned fields every reset path clears. */
function expectDocumentStateCleared(panel: PanelContextType): void {
	expect(panel.analysis()).toBeNull();
	expect(panel.lateAddedIds()).toEqual([]);
	expect(panel.explanationsByTechnologyId()).toEqual({});
	expect(panel.replayHistory()).toEqual([]);
	expect(panel.latestReplaySummary()).toBeNull();
	expect(panel.evidenceState()).toBeNull();
}

afterEach(() => { dispose?.(); dispose = undefined; vi.resetAllMocks(); });

describe('panel reset paths', () => {
	it('tab switch clears document state, notices and errors, and targets the new tab', async () => {
		const app = await mount(identity(7));
		const next = identity(8);
		const pending = Promise.withResolvers<{ ok: true; value: AnalyzeVisibleTabOutput }>();
		calls.analyze.mockReturnValue(pending.promise);
		app.switchTo(next);
		await vi.waitFor(() => expect(app.panel.visibleTabIdentity()).toEqual(next));

		expectDocumentStateCleared(app.panel);
		expect(app.panel.notice()).toBeNull();
		expect(app.panel.errorMessage()).toBe('');
		expect(app.panel.liveUpdateMode()).toBe('unknown');
		expect(app.panel.matcherStatus()).toBe('idle');
		const reset = calls.log.mock.calls.map((call) => call[1]).find((event) => event?.event === 'visible-state-reset' && event.nextUrl === next.url);
		expect(reset).toMatchObject({ previousUrl: 'https://example.invalid/page-7', previousResultCount: 1, sameVisibleIdentity: false });
		pending.resolve({ ok: true, value: command(next) });
	});

	it('stored-snapshot miss after a switch clears document state and records that nothing was preserved', async () => {
		const app = await mount(identity(7));
		const next = identity(8);
		calls.analyze.mockReturnValue(new Promise(() => {}));
		app.switchTo(next);
		await vi.waitFor(() => expect(calls.stored).toHaveBeenCalledWith(next, expect.anything()));
		await vi.waitFor(() => expect(calls.log.mock.calls.map((call) => call[1]?.event)).toContain('stored-analysis-miss'));

		expectDocumentStateCleared(app.panel);
		const miss = calls.log.mock.calls.map((call) => call[1]).find((event) => event?.event === 'stored-analysis-miss');
		expect(miss).toMatchObject({ preservingCurrentTabAnalysis: false, previousResultCount: 0, hostname: next.hostname });
	});

	it('unavailable tab clears document state and the visible identity and shows the failure', async () => {
		const app = await mount(identity(7));
		calls.identity.mockResolvedValue({ ok: false, failure: { code: 'UNSUPPORTED_URL', message: 'This page cannot be inspected.' } });
		app.switchTo(identity(8));
		await vi.waitFor(() => expect(app.panel.visibleTabIdentity()).toBeNull());

		expectDocumentStateCleared(app.panel);
		expect(app.panel.notice()).toBeNull();
		expect(app.panel.errorMessage()).toContain('This page cannot be inspected.');
		expect(app.panel.liveUpdateMode()).toBe('unknown');
		expect(app.panel.matcherStatus()).toBe('idle');
		expect(app.panel.busy()).toBe(false);
	});

	it('preserves permission recovery on refresh until an inspectable tab returns', async () => {
		const app = await mount(identity(7));
		const message = 'Open DeepScope in your browser settings, allow website access, then reload the page.';
		calls.identity.mockResolvedValue({ ok: false, failure: { code: 'PERMISSION_DENIED', message } });
		app.switchTo(identity(8));
		await vi.waitFor(() => expect(app.panel.errorMessage()).toContain(message));
		expect(app.panel.visibleTabIdentity()).toBeNull();
		calls.analyze.mockClear();

		await app.panel.refresh();

		expect(app.panel.errorMessage()).toContain(message);
		expect(calls.analyze).not.toHaveBeenCalled();

		const recovered = identity(9);
		calls.identity.mockResolvedValue({ ok: true, value: recovered });
		app.switchTo(recovered);
		await vi.waitFor(() => {
			expect(app.panel.visibleTabIdentity()).toEqual(recovered);
			expect(app.panel.busy()).toBe(false);
		});
		expect(app.panel.errorMessage()).toBe('');
		expect(calls.analyze).not.toHaveBeenCalled();

		await app.panel.refresh();

		expect(calls.analyze).toHaveBeenCalledOnce();
		expect(calls.analyze).toHaveBeenCalledWith(expect.objectContaining({ mode: 'refresh', target: recovered }));
		expect(app.panel.analysis()?.url).toBe(recovered.url);
	});

	it('clear-data clears document state but keeps the visible tab, matcher status and live-update mode', async () => {
		const first = identity(7);
		const app = await mount(first);
		const matcherStatus = app.panel.matcherStatus();
		const liveUpdateMode = app.panel.liveUpdateMode();
		calls.clear.mockResolvedValue(3);
		await app.panel.clearStoredData();

		expectDocumentStateCleared(app.panel);
		expect(app.panel.visibleTabIdentity()).toEqual(first);
		expect(app.panel.matcherStatus()).toBe(matcherStatus);
		expect(app.panel.liveUpdateMode()).toBe(liveUpdateMode);
		expect(app.panel.errorMessage()).toBe('');
		expect(app.panel.notice()).toEqual({ variant: 'success', text: 'Cleared 3 stored detector records.' });
		expect(app.panel.clearStoredDataInFlight()).toBe(false);
	});
});

describe('stopped observation ownership', () => {
	function observedCommand(target: VisibleTabIdentity, sessionId: string): AnalyzeVisibleTabOutput {
		return {
			...command(target),
			session: makeObservationSession('observing', { sessionId, expectedUrl: target.url }),
			sessionTarget: { tabId: target.tabId, sessionId, expectedUrl: target.url },
		};
	}

	it('keeps stopped controls when late detector revisions arrive for that observation', async () => {
		const first = identity(7);
		const app = await mount(first);
		calls.analyze.mockResolvedValueOnce({ ok: true, value: observedCommand(first, 'document-1') });
		await app.panel.refresh();
		expect(app.panel.liveUpdateMode()).toBe('active');

		const exactRevision = calls.subscribe.mock.lastCall![2] as SnapshotCallback;
		const detector = detectorSnapshot(first, 'solidjs', 3);
		exactRevision({ ...detector, source: 'content', status: 'stopped' });
		expect(app.panel.liveUpdateMode()).toBe('stopped');

		exactRevision({ ...detector, status: 'observing', analysis: { ...detector.analysis, results: [] }, detectionCount: 0 });
		expect(app.panel.liveUpdateMode()).toBe('stopped');
		exactRevision({ ...detector, status: 'observing', revision: 4 });
		expect(app.panel.analysis()?.results[0]?.technologyId).toBe('solidjs');
		expect(app.panel.liveUpdateMode()).toBe('stopped');
		expect(app.panel.notice()?.text).toContain('Observation stopped');

		calls.analyze.mockResolvedValueOnce({ ok: true, value: observedCommand(first, 'document-2') });
		await app.panel.refresh();
		expect(app.panel.liveUpdateMode()).toBe('active');
		expect(app.panel.notice()?.text).not.toContain('Observation stopped');
	});

	it('does not reopen observation from a refresh reply already pending when Stop succeeded', async () => {
		const first = identity(7);
		const app = await mount(first);
		calls.analyze.mockResolvedValueOnce({ ok: true, value: observedCommand(first, 'document-1') });
		await app.panel.refresh();
		expect(app.panel.liveUpdateMode()).toBe('active');

		const pending = Promise.withResolvers<{ ok: true; value: AnalyzeVisibleTabOutput }>();
		calls.analyze.mockClear();
		calls.analyze.mockReturnValueOnce(pending.promise);
		const earlierRefresh = app.panel.refresh();
		await vi.waitFor(() => expect(calls.analyze).toHaveBeenCalledOnce());
		calls.stop.mockResolvedValue({
			ok: true,
			value: makeObservationSession('stopped', { sessionId: 'document-1', expectedUrl: first.url, stopReason: 'manual' }),
		});
		await app.panel.stopObservation();
		expect(app.panel.liveUpdateMode()).toBe('stopped');

		pending.resolve({ ok: true, value: observedCommand(first, 'document-2') });
		await earlierRefresh;
		expect(app.panel.liveUpdateMode()).toBe('stopped');
		expect(app.panel.notice()?.text).toContain('Observation stopped');
		expect(calls.stop.mock.calls.map(([target]) => target.sessionId)).toEqual(['document-1', 'document-2']);

		calls.analyze.mockResolvedValueOnce({ ok: true, value: observedCommand(first, 'document-3') });
		await app.panel.refresh();
		expect(app.panel.liveUpdateMode()).toBe('active');
		expect(calls.stop.mock.calls.map(([target]) => target.sessionId)).toEqual(['document-1', 'document-2']);
	});
});

describe('panel snapshot subscription ownership', () => {
	it('drops a retired origin callback after narrowing to an exact session', async () => {
		const first = identity(7);
		const app = await mount(first);
		expect(calls.subscribe).toHaveBeenCalledTimes(1);
		const [target, key, originRevision] = calls.subscribe.mock.calls[0]!;
		expect(target).toEqual(first);
		expect(key).toBeNull();
		const releaseOrigin = calls.subscribe.mock.results[0]!.value;
		const exactSnapshot = detectorSnapshot(first, 'solidjs', 200);

		(originRevision as SnapshotCallback)(exactSnapshot);
		expect(releaseOrigin).toHaveBeenCalledOnce();
		expect(calls.subscribe).toHaveBeenLastCalledWith(first, exactSnapshot.key, expect.any(Function));
		expect(app.panel.analysis()?.results[0]?.technologyId).toBe('solidjs');

		(originRevision as SnapshotCallback)(detectorSnapshot(first, 'retired-origin', 201));
		expect(app.panel.analysis()?.results[0]?.technologyId).toBe('solidjs');

		const exactRevision = calls.subscribe.mock.lastCall![2] as SnapshotCallback;
		exactRevision(detectorSnapshot(first, 'current-session', 202));
		expect(app.panel.analysis()?.results[0]?.technologyId).toBe('current-session');
	});

	it('revokes callbacks on tab reset and releases the active listener on disposal', async () => {
		const first = identity(7);
		const app = await mount(first);
		const firstRevision = calls.subscribe.mock.lastCall![2] as SnapshotCallback;
		const releaseFirst = calls.subscribe.mock.results.at(-1)!.value;

		const next = identity(8);
		app.switchTo(next);
		await vi.waitFor(() => expect(app.panel.visibleTabIdentity()).toEqual(next));
		expect(releaseFirst).toHaveBeenCalledOnce();
		const releaseNext = calls.subscribe.mock.results.at(-1)!.value;

		app.switchTo(first);
		await vi.waitFor(() => expect(app.panel.visibleTabIdentity()).toEqual(first));
		expect(releaseNext).toHaveBeenCalledOnce();
		expect(app.panel.analysis()).toBeNull();

		firstRevision(detectorSnapshot(first, 'retired-activation', 203));
		expect(app.panel.analysis()).toBeNull();

		const currentRevision = calls.subscribe.mock.lastCall![2] as SnapshotCallback;
		currentRevision(detectorSnapshot(first, 'current-activation', 204));
		expect(app.panel.analysis()?.results[0]?.technologyId).toBe('current-activation');
		const releaseCurrent = calls.subscribe.mock.results.at(-1)!.value;
		dispose?.();
		dispose = undefined;
		expect(releaseCurrent).toHaveBeenCalledOnce();
		currentRevision(detectorSnapshot(first, 'retired-panel', 205));
		expect(app.panel.analysis()?.results[0]?.technologyId).toBe('current-activation');
	});
});
