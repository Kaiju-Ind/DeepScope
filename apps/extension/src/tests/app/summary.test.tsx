// @vitest-environment jsdom
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { expect, it, vi } from 'vitest';

import { getAnalysisActivity } from '../../app/model/matcher.ts';
import { SummaryPage } from '../../app/pages/summary.tsx';
import { useSummary, type SummaryPageType } from '../../app/panel/context.ts';
import type { VisibleTabIdentity } from '../../lib/messaging/index.ts';

vi.mock('../../app/panel/context.ts', () => ({ useSummary: vi.fn() }));

it('guides private tab users to Refresh and keeps live wording for regular tabs', () => {
	const tab: VisibleTabIdentity = {
		tabId: 7,
		windowId: 1,
		frameId: 0,
		incognito: false,
		url: 'https://example.invalid/',
		urlHash: 'url',
		originHash: 'origin',
		hostname: 'example.invalid',
	};
	const [visibleTabIdentity, setVisibleTabIdentity] = createSignal(tab);
	const [lateAddedIds, setLateAddedIds] = createSignal<string[]>([]);
	const refresh = vi.fn(async () => {});
	const summary: SummaryPageType = {
		visibleTabIdentity,
		busy: () => false,
		liveUpdateMode: () => 'active',
		notice: () => null,
		errorMessage: () => '',
		analysis: () => null,
		resultCount: () => 0,
		groupedResults: () => [],
		lateAddedIds,
		hasLateDetections: () => lateAddedIds().length > 0,
		liveUpdateChipLabel: () => 'Observing',
		evidenceCompletenessLabel: () => '',
		analysisActivity: () => getAnalysisActivity({
			matcherStatus: 'idle',
			workflowBusy: false,
			analysisRequestInFlight: false,
			queuedVisibleAnalysis: false,
		}),
		matcherStatus: () => 'idle',
		refresh,
		stopObservation: async () => {},
	};
	vi.mocked(useSummary).mockReturnValue(summary);
	const host = document.createElement('div');
	document.body.append(host);
	const dispose = render(() => <SummaryPage />, host);
	const observation = () => host.querySelector('[role="alert"]')?.textContent;
	try {
		expect(observation()).toContain('Watching for additional technologies');
		expect(observation()).toContain('without requiring a manual refresh');

		setVisibleTabIdentity({ ...tab, tabId: 8, incognito: true });
		expect(observation()).toContain('Private tab results');
		expect(observation()).toContain('Use Refresh to check for new findings.');
		expect(observation()).not.toContain('without requiring a manual refresh');
		const refreshButton = host.querySelector<HTMLButtonElement>('button[aria-label="Refresh site analysis"]')!;
		expect(refreshButton.disabled).toBe(false);
		refreshButton.click();
		expect(refresh).toHaveBeenCalledOnce();

		setVisibleTabIdentity(tab);
		setLateAddedIds(['ghost']);
		expect(observation()).toContain('Additional technologies detected');
		expect(observation()).toContain('1 technology appeared after the initial result');
		expect(observation()).not.toContain('Private tab results');
	} finally {
		dispose();
		host.remove();
		vi.mocked(useSummary).mockReset();
	}
});
