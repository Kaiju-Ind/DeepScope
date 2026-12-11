import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

// Safari 18.4, the minimum in the extension manifest, shipped on Ventura.
const minimumMacOS = '13.0';
const settingName = 'MACOSX_DEPLOYMENT_TARGET';

/** Only generated Apple configuration fields used by the packaging check are retained. */
type ProjectFormat = 'xcproj' | 'pbxproj';
type BuildSettings = Record<string, unknown>;
type JsonTarget = { name: string; 'product-type': string; 'build-settings': BuildSettings };
type JsonProject = { targets: JsonTarget[]; 'build-settings': BuildSettings };
type ConfigurationOwner = { buildConfigurationList: string };
type LegacyObjectByKind = {
 PBXProject: ConfigurationOwner & { isa: 'PBXProject'; targets: string[] };
 PBXNativeTarget: ConfigurationOwner & { isa: 'PBXNativeTarget'; name: string; productType: string };
 XCConfigurationList: { isa: 'XCConfigurationList'; buildConfigurations: string[] };
 XCBuildConfiguration: { isa: 'XCBuildConfiguration'; buildSettings: BuildSettings; baseConfigurationReference?: string; baseConfigurationReferenceAnchor?: string };
};
type LegacyProject = { rootObject: string; objects: Record<string, LegacyObjectByKind[keyof LegacyObjectByKind]> };

/**
 * @param {string} source
 * @returns {unknown}
 */
function decode(source: string): unknown {
	// The current .xcproj permits trailing commas and older .pbxproj is OpenStep.
	// Apple parses both. The normalized JSON here is only for validation.
	const plutil = process.platform === 'darwin' ? '/usr/bin/plutil' : 'plutil';
	return JSON.parse(execFileSync(plutil, ['-convert', 'json', '-o', '-', '-'], { input: source, encoding: 'utf8' }));
}

/**
 * @param {unknown} project Apple's output normalized through plutil.
 * @param {ProjectFormat} format The generated format selects its configuration layout.
 * @returns {{ project: BuildSettings[], targets: BuildSettings[] }}
 */
function projectSettings(project: unknown, format: ProjectFormat): { project: BuildSettings[]; targets: BuildSettings[] } {
	if (format === 'xcproj') {
		const document = (project as JsonProject);
		const nativeTargets = [
			['DeepScope', 'application'],
			['DeepScope Extension', 'app-extension'],
		];
		const targets = nativeTargets.map(([name, type]) =>
			document.targets.find((target) => target.name === name && target['product-type'] === type));
		if (document.targets.length !== targets.length || targets.some((target) => !target)) {
			throw new Error('expected the generated macOS app and app-extension targets');
		}
		return {
			project: [document['build-settings']],
			targets: targets.map((target) => (target!)['build-settings']),
		};
	}

	const { objects, rootObject } = (project as LegacyProject);
	/**
	 * @template {keyof LegacyObjectByKind} Kind
	 * @param {string} id
	 * @param {Kind} type
	 * @returns {LegacyObjectByKind[Kind]}
	 */
	function object<Kind extends keyof LegacyObjectByKind>(id: string, type: Kind): LegacyObjectByKind[Kind] {
		const entry = objects[id];
		if (entry?.isa !== type) throw new Error(`expected ${type} for ${id}`);
		return (entry as LegacyObjectByKind[Kind]);
	}
	/** @param {ConfigurationOwner} owner */
	function settings(owner: ConfigurationOwner) {
		const list = object(owner.buildConfigurationList, 'XCConfigurationList');
		if (!list.buildConfigurations.length) throw new Error('empty build configuration list');
		return list.buildConfigurations.map((id) => {
			const config = object(id, 'XCBuildConfiguration');
			if (config.baseConfigurationReference || config.baseConfigurationReferenceAnchor) {
				throw new Error('external build settings are unsupported in generated Safari projects');
			}
			return config.buildSettings;
		});
	}

	const root = object(rootObject, 'PBXProject');
	const targets = root.targets.map((id) => object(id, 'PBXNativeTarget'));
	if (targets.length !== 2
		|| !targets.some((target) => target.name === 'DeepScope' && target.productType === 'com.apple.product-type.application')
		|| !targets.some((target) => target.name === 'DeepScope Extension' && target.productType === 'com.apple.product-type.app-extension')) {
		throw new Error('expected the generated macOS app and app-extension targets');
	}
	return { project: settings(root), targets: targets.flatMap(settings) };
}

/**
 * Set the generated macOS floor before the project is built or handed off for signing.
 * @param {string} projectDirectory
 */
export function setSafariDeploymentTarget(projectDirectory: string) {
	const formats = (['xcproj', 'pbxproj'] as const).filter((format) =>
		lstatSync(join(projectDirectory, `project.${format}`), { throwIfNoEntry: false }) !== undefined);
	if (formats.length !== 1) throw new Error('expected exactly one generated project.xcproj or project.pbxproj');
	const format = formats[0]!;
	const path = join(projectDirectory, `project.${format}`);
	try {
		if (!lstatSync(path).isFile()) throw new Error('project configuration is not a regular file');
		const source = readFileSync(path, 'utf8');
		const expected = decode(source);
		const scopes = projectSettings(expected, format);
		if (!scopes.project.every((settings) => settings.SDKROOT === 'macosx' && Object.hasOwn(settings, settingName))) {
			throw new Error('expected a macOS deployment target on every project build configuration');
		}

		let expectedEdits = 0;
		for (const settings of [...scopes.project, ...scopes.targets]) {
			if (Object.keys(settings).some((key) => key.startsWith(`${settingName}[`))) {
				throw new Error('conditional macOS deployment targets are unsupported in generated Safari projects');
			}
			if (!Object.hasOwn(settings, settingName)) continue;
			if (typeof settings[settingName] !== 'string' || !/^\d+(?:\.\d+)*$/.test(settings[settingName])) {
				throw new Error('expected a numeric macOS deployment target');
			}
			settings[settingName] = minimumMacOS;
			expectedEdits += 1;
		}

		// Keep the native format, comments and all other bytes in the signing handoff.
		const assignment = format === 'xcproj'
			? /^([ \t]*"MACOSX_DEPLOYMENT_TARGET"[ \t]*:[ \t]*)(")\d+(?:\.\d+)*"(?=[ \t]*(?:,|$))/gm
			: /^([ \t]*MACOSX_DEPLOYMENT_TARGET[ \t]*=[ \t]*)("?)\d+(?:\.\d+)*\2(?=[ \t]*;)/gm;
		let edits = 0;
		const updated = source.replace(assignment, (_, prefix, quote) => {
			edits += 1;
			return `${prefix}${quote}${minimumMacOS}${quote}`;
		});
		if (edits !== expectedEdits || !isDeepStrictEqual(decode(updated), expected)) {
			throw new Error('could not change all deployment targets without changing other project settings');
		}
		writeFileSync(path, updated);
	} catch (error) {
		throw new Error(`unsupported generated Safari project at ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
	}
}
