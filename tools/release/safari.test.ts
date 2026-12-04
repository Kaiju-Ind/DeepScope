import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contents, workspace } from './fixture.ts';

/** The real task runs against a disposable checkout and inert Apple tool adapters. */
const task = fileURLToPath(new URL('../../.mise/tasks/safari-project', import.meta.url));
/** Use the actual owner when the task delegates to Node; keep cwd-owned fixture data separate. */
const owner = fileURLToPath(new URL('./safari.mjs', import.meta.url));

/** Retain native argument order and create only the output the adapter was explicitly given. */
function project(format: 'xcproj' | 'pbxproj' | 'unsupported' = 'xcproj') {
	const fixture = workspace();
	const adapters = join(fixture.root, 'adapters');
	const trace = join(fixture.root, 'native.jsonl');
	const source = join(fixture.checkout, '.output/safari-mv3');
	const out = join(fixture.checkout, '.output/safari-xcode');
	const projectSource = format === 'unsupported'
		? 'unsupported fixture'
		: readFileSync(new URL(`./fixtures/safari-project.${format}`, import.meta.url), 'utf8');
	const generatedProject = 'DeepScope/DeepScope.xcodeproj/project.' + format;
	mkdirSync(adapters);
	// Unavailable on standard Linux runners. The portable tests use strict JSON;
	// the macOS tests exercise Apple's decoder for both generated formats.
	if (process.platform !== 'darwin') {
		const plutil = join(adapters, 'plutil');
		writeFileSync(plutil, `#!${process.execPath}
process.stdout.write(JSON.stringify(JSON.parse(require('node:fs').readFileSync(0, 'utf8'))));
`);
		chmodSync(plutil, 0o755);
	}
	mkdirSync(join(fixture.checkout, 'tools/release'), { recursive: true });
	symlinkSync(owner, join(fixture.checkout, 'tools/release/safari.mjs'));
	for (const tool of ['xcrun', 'xcodebuild']) {
		const path = join(adapters, tool);
		writeFileSync(path, `#!${process.execPath}
const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
appendFileSync(process.env.SAFARI_TRACE, JSON.stringify({ tool: ${JSON.stringify(tool)}, args }) + '\\n');
if (${JSON.stringify(tool)} === 'xcrun') {
  const out = args[args.indexOf('--project-location') + 1];
  mkdirSync(join(out, 'DeepScope/DeepScope.xcodeproj'), { recursive: true });
  writeFileSync(join(out, ${JSON.stringify(generatedProject)}), ${JSON.stringify(projectSource)});
}
process.exit(Number(process.env[${JSON.stringify(tool === 'xcrun' ? 'SAFARI_PACKAGE_STATUS' : 'SAFARI_BUILD_STATUS')}] || 0));
`);
		chmodSync(path, 0o755);
	}
	return {
		...fixture, source, out, projectSource,
		projectContents() { return readFileSync(join(out, generatedProject), 'utf8'); },
		/** Invoke Bash exactly as Mise does after resolving the usage flags. */
		command(output = out, options: { source?: string; noBuild?: boolean; packageStatus?: number; buildStatus?: number } = {}) {
			return spawnSync('bash', [task], {
				cwd: fixture.checkout, encoding: 'utf8', timeout: 5_000,
				env: {
					...process.env, PATH: [adapters, dirname(process.execPath), process.env.PATH].join(':'),
					usage_source: options.source ?? source, usage_out: output,
					usage_bundle_id: 'local.deepscope.DeepScope', usage_no_build: String(options.noBuild ?? false),
					SAFARI_TRACE: trace, SAFARI_PACKAGE_STATUS: String(options.packageStatus ?? 0),
					SAFARI_BUILD_STATUS: String(options.buildStatus ?? 0),
				},
			});
		},
		/** Native calls are evidence that validation handed ownership to an Apple tool. */
		calls(): { tool: string; args: string[] }[] {
			return existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
		},
	};
}

describe('Safari project destination ownership', () => {
	it.each(['source', 'checkout', 'unrelated', 'empty', 'file', 'symlink', 'dangling', 'parent alias'])(
		'refuses an existing %s destination before invoking native tools', (kind) => {
			const fixture = project();
			let out = fixture.out;
			if (kind === 'source') out = fixture.source;
			else if (kind === 'checkout') out = fixture.checkout;
			else if (kind === 'file') writeFileSync(out, 'retain this file');
			else if (kind === 'symlink') symlinkSync(fixture.source, out);
			else if (kind === 'dangling') symlinkSync(join(fixture.root, 'absent'), out);
			else if (kind === 'parent alias') {
				const alias = join(fixture.root, 'alias');
				symlinkSync(dirname(fixture.source), alias);
				out = join(alias, 'safari-mv3');
			} else {
				mkdirSync(out);
				if (kind === 'unrelated') writeFileSync(join(out, 'KEEP.txt'), 'retain these unrelated bytes');
			}
			const before = contents(fixture.checkout);
			const result = fixture.command(out);
			expect(result.status, result.stderr).toBe(1);
			expect(result.stderr).toContain('destination already exists');
			expect(fixture.calls()).toEqual([]);
			expect(contents(fixture.checkout)).toEqual(before);
		},
	);

	it.each([false, true])('refuses an absent output inside the source after parent alias resolution: %s', (alias) => {
		const fixture = project();
		let parent = fixture.source;
		if (alias) {
			parent = join(fixture.root, 'source-alias');
			symlinkSync(fixture.source, parent);
		}
		const before = contents(fixture.checkout);
		const result = fixture.command(join(parent, 'new-project'));
		expect(result.status, result.stderr).toBe(1);
		expect(result.stderr).toContain('overlaps the extension input');
		expect(fixture.calls()).toEqual([]);
		expect(contents(fixture.checkout)).toEqual(before);
	});

	it('requires an existing destination parent before native generation', () => {
		const fixture = project();
		const before = contents(fixture.checkout);
		const result = fixture.command(join(fixture.root, 'missing/project'));
		expect(result.status, result.stderr).toBe(1);
		expect(fixture.calls()).toEqual([]);
		expect(existsSync(join(fixture.root, 'missing'))).toBe(false);
		expect(contents(fixture.checkout)).toEqual(before);
	});

	it('requires the unpacked manifest before native generation', () => {
		const fixture = project();
		const before = contents(fixture.checkout);
		const result = fixture.command(fixture.out, { source: fixture.checkout });
		expect(result.status, result.stderr).toBe(1);
		expect(fixture.calls()).toEqual([]);
		expect(contents(fixture.checkout)).toEqual(before);
	});
});

describe('Safari project native commands', () => {
	it('passes resolved paths and builds the generated project without forced overwrite or signing', () => {
		const fixture = project();
		const parent = join(fixture.root, 'parent with spaces');
		mkdirSync(parent);
		const alias = join(fixture.root, 'parent-alias');
		symlinkSync(parent, alias);
		const out = join(realpathSync(parent), 'project with spaces');
		const input = contents(fixture.source);
		const result = fixture.command(join(alias, 'project with spaces'));
		expect(result.status, result.stderr).toBe(0);
		expect(fixture.calls()).toEqual([
			{ tool: 'xcrun', args: ['safari-web-extension-packager', realpathSync(fixture.source), '--project-location', out,
				'--app-name', 'DeepScope', '--bundle-identifier', 'local.deepscope.DeepScope',
				'--macos-only', '--swift', '--copy-resources', '--no-open', '--no-prompt'] },
			{ tool: 'xcodebuild', args: ['-project', join(out, 'DeepScope/DeepScope.xcodeproj'), '-scheme', 'DeepScope',
				'-configuration', 'Release', '-derivedDataPath', join(out, 'DerivedData'), 'CODE_SIGNING_ALLOWED=NO', 'build'] },
		]);
		expect(contents(fixture.source)).toEqual(input);
	});

	it('generates without building when no-build is selected', () => {
		const fixture = project();
		const result = fixture.command(fixture.out, { noBuild: true });
		expect(result.status, result.stderr).toBe(0);
		expect(fixture.calls().map(({ tool }) => tool)).toEqual(['xcrun']);
		expect(fixture.calls()[0]!.args).not.toContain('--force');
		expect(fixture.projectContents()).toBe(fixture.projectSource.replace(/"(?:12\.0|27\.2)"/g, '"13.0"'));
	});

	it.skipIf(process.platform !== 'darwin')('persists the macOS floor in an OpenStep project without replacing other bytes', () => {
		const fixture = project('pbxproj');
		const result = fixture.command(fixture.out, { noBuild: true });
		expect(result.status, result.stderr).toBe(0);
		expect(fixture.calls().map(({ tool }) => tool)).toEqual(['xcrun']);
		expect(fixture.projectContents()).toBe(fixture.projectSource.replace(/(MACOSX_DEPLOYMENT_TARGET = "?)(?:12\.0|27\.1)/g, (_, prefix: string) => prefix + '13.0'));
	});

	it('rejects an unsupported generated format before Xcode builds it', () => {
		const fixture = project('unsupported');
		const result = fixture.command();
		expect(result.status, result.stderr).toBe(1);
		expect(result.stderr).toContain('expected exactly one generated project.xcproj or project.pbxproj');
		expect(fixture.calls().map(({ tool }) => tool)).toEqual(['xcrun']);
		expect(fixture.projectContents()).toBe(fixture.projectSource);
	});

	it.each(['package', 'build'] as const)('retains generated evidence and the native %s failure status', (stage) => {
		const fixture = project();
		const before = contents(fixture.source);
		const result = fixture.command(fixture.out, stage === 'package' ? { packageStatus: 23 } : { buildStatus: 42 });
		expect(result.status, result.stderr).toBe(stage === 'package' ? 23 : 42);
		expect(fixture.calls().map(({ tool }) => tool)).toEqual(stage === 'package' ? ['xcrun'] : ['xcrun', 'xcodebuild']);
		const expected = stage === 'package' ? fixture.projectSource : fixture.projectSource.replace(/"(?:12\.0|27\.2)"/g, '"13.0"');
		expect(fixture.projectContents()).toBe(expected);
		expect(contents(fixture.source)).toEqual(before);
	});
});
