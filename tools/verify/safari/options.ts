import { parseArgs } from 'node:util';

/** Parse the Safari driver's native command-line options before acquiring resources. */
export function read() {
const { values: options } = parseArgs({
	options: {
		extension: { type: 'string', default: '.output/safari-mv3' },
		stp: { type: 'boolean', default: false },
		driver: { type: 'string' },
		'base-url': { type: 'string' },
		'check-only': { type: 'boolean', default: false },
		diagnose: { type: 'boolean', default: false },
		only: { type: 'string' },
		// WebKit unloads idle background content after 30 s
		// (WebExtensionContext::scheduleBackgroundContentToUnload).
		'idle-timeout': { type: 'string', default: '30000' },
		'stress-rounds': { type: 'string', default: '12' },
		seed: { type: 'string' },
		minutes: { type: 'string' },
		quick: { type: 'boolean', default: false },
		tabs: { type: 'string' },
		windows: { type: 'string' },
		'no-real': { type: 'boolean', default: false },
		'no-idle': { type: 'boolean', default: false },
		out: { type: 'string' },
		port: { type: 'string', default: '4445' },
	},
});
return options;
}
