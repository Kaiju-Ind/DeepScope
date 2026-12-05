/**
 * Published revisions of the `example.page` test contract, one record each. Never edit a published record: a new
 * revision adds a new one. Kept as a TypeScript fixture so installed-package tests can follow the import.
 */
export const revisions = {
	1: { url: 'https://example.com/a' },
	2: { revision: 2, url: 'https://example.com/b', depth: 3, link: 'https://example.com/b' },
	3: { revision: 3, url: 'https://example.com/c', depth: 1, tags: ['new'], addedLater: true },
} as const;
