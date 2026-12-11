#!/usr/bin/env node
/** Generate a fresh Safari Xcode project and optionally build it without signing. */
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { setSafariDeploymentTarget } from './safari-deployment-target.ts';

/**
 * Resolve input and destination parents before native tools acquire the output.
 * Existing projects may contain manual Xcode changes, so this command never
 * replaces them. The parent must already exist; aliases cannot hide an output
 * inside the extension that the packager will copy.
 * @param {string} sourcePath Unpacked extension containing manifest.json.
 * @param {string} outputPath New project directory with an existing parent.
 */
function paths(sourcePath: string, outputPath: string) {
	const requested = resolve(outputPath);
	if (lstatSync(requested, { throwIfNoEntry: false })) {
		throw new Error(`destination already exists: ${requested}; retain it and choose another --out directory`);
	}
	const source = realpathSync(sourcePath);
	if (!statSync(source).isDirectory() || !statSync(join(source, 'manifest.json')).isFile()) {
		throw new Error(`extension input must contain manifest.json: ${sourcePath}`);
	}
	const parent = realpathSync(dirname(requested));
	if (!statSync(parent).isDirectory()) throw new Error(`destination parent must be a directory: ${parent}`);
	const out = join(parent, basename(requested));
	const rest = relative(source, out);
	if (rest === '' || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`))) {
		throw new Error(`destination ${out} overlaps the extension input ${source}`);
	}
	return { source, out };
}

try {
	const { values } = parseArgs({
		options: {
			source: { type: 'string', default: '.output/safari-mv3' },
			out: { type: 'string', default: '.output/safari-xcode' },
			'bundle-id': { type: 'string', default: 'local.deepscope.DeepScope' },
			'no-build': { type: 'boolean', default: false },
		},
	});
	const { source, out } = paths(values.source, values.out);
	// No --force: the packager must also refuse an output created after validation.
	// Copied resources keep generated-project edits separate from the input build.
	execFileSync('xcrun', [
		'safari-web-extension-packager', source, '--project-location', out,
		'--app-name', 'DeepScope', '--bundle-identifier', values['bundle-id'],
		'--macos-only', '--swift', '--copy-resources', '--no-open', '--no-prompt',
	], { stdio: 'inherit' });
	const project = join(out, 'DeepScope/DeepScope.xcodeproj');
	setSafariDeploymentTarget(project);
	if (!values['no-build']) {
		execFileSync('xcodebuild', [
			'-project', project, '-scheme', 'DeepScope',
			'-configuration', 'Release', '-derivedDataPath', join(out, 'DerivedData'),
			'CODE_SIGNING_ALLOWED=NO', 'build',
		], { stdio: 'inherit' });
	}
	console.log(`Safari project: ${project}`);
} catch (error) {
	// Keep partial native output for inspection and retain a child's failure code.
	console.error(`safari-project: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = error instanceof Error && 'status' in error && typeof error.status === 'number' && error.status > 0
		? error.status : 1;
}
