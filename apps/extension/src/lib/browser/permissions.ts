import { browser } from 'wxt/browser';

import { errorResponse, type ExtensionFailure } from "../messaging/result.ts";

/** The website access DeepScope's manifest asks for. */
const WEBSITE_ORIGINS = ['http://*/*', 'https://*/*'];

/** Reserved for future optional deeper-detection features such as headers. */
export async function hasHostPermission(url: string): Promise<boolean> {
	return browser.permissions.contains({ origins: [new URL(url).origin + '/*'] });
}

/**
 * Explain a tab whose URL the browser withholds.
 *
 * Browsers can hide `tab.url` when the user withholds website access.
 * Return PERMISSION_DENIED with steps to recover when the permission check
 * confirms that access is off. If access is granted or the check fails,
 * keep the NO_ACTIVE_TAB response for a missing URL.
 */
export async function missingUrlFailure(): Promise<ExtensionFailure> {
	const granted = await Promise.resolve()
		.then(() => browser.permissions.contains({ origins: WEBSITE_ORIGINS }))
		.catch(() => true);
	if (!granted) {
		return errorResponse(
			'PERMISSION_DENIED',
			'DeepScope needs website access to inspect this page. Open DeepScope in your browser\'s extension settings, allow website access, then reload the page.',
		);
	}
	return errorResponse('NO_ACTIVE_TAB', 'The browser tab does not have an inspectable URL yet.');
}
