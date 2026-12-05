import type { CategoryId, DetectionRule, TechnologyDefinition } from '@/lib/detection/types';
export { SOURCE_LIMITS } from '../../lib/detection/source-limits.ts';
import { frameworkTechnologyDefinitions } from '../../../../../packages/registry/catalog/framework';
import { uiLibraryTechnologyDefinitions } from '../../../../../packages/registry/catalog/ui-library';
import { routerTechnologyDefinitions } from '../../../../../packages/registry/catalog/router';
import { bundlerTechnologyDefinitions } from '../../../../../packages/registry/catalog/bundler';
import { transpilerTechnologyDefinitions } from '../../../../../packages/registry/catalog/transpiler';
import { minifierTechnologyDefinitions } from '../../../../../packages/registry/catalog/minifier';
import { moduleFormatTechnologyDefinitions } from '../../../../../packages/registry/catalog/module-format';
import { stylingLibraryTechnologyDefinitions } from '../../../../../packages/registry/catalog/styling-library';
import { stylingProcessorTechnologyDefinitions } from '../../../../../packages/registry/catalog/styling-processor';
import { stateManagementTechnologyDefinitions } from '../../../../../packages/registry/catalog/state-management';
import { httpClientTechnologyDefinitions } from '../../../../../packages/registry/catalog/http-client';
import { apiPatternTechnologyDefinitions } from '../../../../../packages/registry/catalog/api-pattern';
import { analyticsTechnologyDefinitions } from '../../../../../packages/registry/catalog/analytics';
import { monitoringErrorTrackingTechnologyDefinitions } from '../../../../../packages/registry/catalog/monitoring-error-tracking';
import { datesTechnologyDefinitions } from '../../../../../packages/registry/catalog/dates';
import { translationsTechnologyDefinitions } from '../../../../../packages/registry/catalog/translations';
import { animationTechnologyDefinitions } from '../../../../../packages/registry/catalog/animation';
import { formSchemaLibraryTechnologyDefinitions } from '../../../../../packages/registry/catalog/form-schema-library';
import { tableLibraryTechnologyDefinitions } from '../../../../../packages/registry/catalog/table-library';
import { componentLibraryTechnologyDefinitions } from '../../../../../packages/registry/catalog/component-library';
import { platformCmsBuilderTechnologyDefinitions } from '../../../../../packages/registry/catalog/platform-cms-builder';
import { advertisingPaidMediaTechnologyDefinitions } from '../../../../../packages/registry/catalog/advertising-paid-media';
import { experimentationOptimizationTechnologyDefinitions } from '../../../../../packages/registry/catalog/experimentation-optimization';
import { accessibilityTechnologyDefinitions } from '../../../../../packages/registry/catalog/accessibility';
import { businessToolsTechnologyDefinitions } from '../../../../../packages/registry/catalog/business-tools';
import { bookingSchedulingTechnologyDefinitions } from '../../../../../packages/registry/catalog/booking-scheduling';
import { authenticationIdentityTechnologyDefinitions } from '../../../../../packages/registry/catalog/authentication-identity';
import { privacyComplianceTechnologyDefinitions } from '../../../../../packages/registry/catalog/privacy-compliance';
import { securityTechnologyDefinitions } from '../../../../../packages/registry/catalog/security';
import { commerceOperationsTechnologyDefinitions } from '../../../../../packages/registry/catalog/commerce-operations';
import { ecommerceExtensionsTechnologyDefinitions } from '../../../../../packages/registry/catalog/ecommerce-extensions';
import { wordpressEcosystemTechnologyDefinitions } from '../../../../../packages/registry/catalog/wordpress-ecosystem';
import { contentPublishingTechnologyDefinitions } from '../../../../../packages/registry/catalog/content-publishing';
import { communityUgcTechnologyDefinitions } from '../../../../../packages/registry/catalog/community-ugc';
import { searchTechnologyDefinitions } from '../../../../../packages/registry/catalog/search';
import { richTextEditorsTechnologyDefinitions } from '../../../../../packages/registry/catalog/rich-text-editors';
import { emailMessagingTechnologyDefinitions } from '../../../../../packages/registry/catalog/email-messaging';
import { marketingAutomationTechnologyDefinitions } from '../../../../../packages/registry/catalog/marketing-automation';
import { tagManagementTechnologyDefinitions } from '../../../../../packages/registry/catalog/tag-management';
import { surveysFeedbackTechnologyDefinitions } from '../../../../../packages/registry/catalog/surveys-feedback';
import { mapsLocationTechnologyDefinitions } from '../../../../../packages/registry/catalog/maps-location';
import { mediaVideoTechnologyDefinitions } from '../../../../../packages/registry/catalog/media-video';
import { infrastructureHostingTechnologyDefinitions } from '../../../../../packages/registry/catalog/infrastructure-hosting';
import { serverRuntimeInfraTechnologyDefinitions } from '../../../../../packages/registry/catalog/server-runtime-infra';
import { networkHardwareTechnologyDefinitions } from '../../../../../packages/registry/catalog/network-hardware';
import { mobileTechnologyDefinitions } from '../../../../../packages/registry/catalog/mobile';
import { developerToolingTechnologyDefinitions } from '../../../../../packages/registry/catalog/developer-tooling';
import { graphicsVisualizationTechnologyDefinitions } from '../../../../../packages/registry/catalog/graphics-visualization';
import { widgetsMiscTechnologyDefinitions } from '../../../../../packages/registry/catalog/widgets-misc';
import { domainParkingTechnologyDefinitions } from '../../../../../packages/registry/catalog/domain-parking';
import { fundraisingDonationsTechnologyDefinitions } from '../../../../../packages/registry/catalog/fundraising-donations';

export const technologyDefinitionsByCategory = {
	"framework": frameworkTechnologyDefinitions,
	"ui-library": uiLibraryTechnologyDefinitions,
	"router": routerTechnologyDefinitions,
	"bundler": bundlerTechnologyDefinitions,
	"transpiler": transpilerTechnologyDefinitions,
	"minifier": minifierTechnologyDefinitions,
	"module-format": moduleFormatTechnologyDefinitions,
	"styling-library": stylingLibraryTechnologyDefinitions,
	"styling-processor": stylingProcessorTechnologyDefinitions,
	"state-management": stateManagementTechnologyDefinitions,
	"http-client": httpClientTechnologyDefinitions,
	"api-pattern": apiPatternTechnologyDefinitions,
	"analytics": analyticsTechnologyDefinitions,
	"monitoring-error-tracking": monitoringErrorTrackingTechnologyDefinitions,
	"dates": datesTechnologyDefinitions,
	"translations": translationsTechnologyDefinitions,
	"animation": animationTechnologyDefinitions,
	"form-schema-library": formSchemaLibraryTechnologyDefinitions,
	"table-library": tableLibraryTechnologyDefinitions,
	"component-library": componentLibraryTechnologyDefinitions,
	"platform-cms-builder": platformCmsBuilderTechnologyDefinitions,
	"advertising-paid-media": advertisingPaidMediaTechnologyDefinitions,
	"experimentation-optimization": experimentationOptimizationTechnologyDefinitions,
	"accessibility": accessibilityTechnologyDefinitions,
	"business-tools": businessToolsTechnologyDefinitions,
	"booking-scheduling": bookingSchedulingTechnologyDefinitions,
	"authentication-identity": authenticationIdentityTechnologyDefinitions,
	"privacy-compliance": privacyComplianceTechnologyDefinitions,
	"security": securityTechnologyDefinitions,
	"commerce-operations": commerceOperationsTechnologyDefinitions,
	"ecommerce-extensions": ecommerceExtensionsTechnologyDefinitions,
	"wordpress-ecosystem": wordpressEcosystemTechnologyDefinitions,
	"content-publishing": contentPublishingTechnologyDefinitions,
	"community-ugc": communityUgcTechnologyDefinitions,
	"search": searchTechnologyDefinitions,
	"rich-text-editors": richTextEditorsTechnologyDefinitions,
	"email-messaging": emailMessagingTechnologyDefinitions,
	"marketing-automation": marketingAutomationTechnologyDefinitions,
	"tag-management": tagManagementTechnologyDefinitions,
	"surveys-feedback": surveysFeedbackTechnologyDefinitions,
	"maps-location": mapsLocationTechnologyDefinitions,
	"media-video": mediaVideoTechnologyDefinitions,
	"infrastructure-hosting": infrastructureHostingTechnologyDefinitions,
	"server-runtime-infra": serverRuntimeInfraTechnologyDefinitions,
	"network-hardware": networkHardwareTechnologyDefinitions,
	"mobile": mobileTechnologyDefinitions,
	"developer-tooling": developerToolingTechnologyDefinitions,
	"graphics-visualization": graphicsVisualizationTechnologyDefinitions,
	"widgets-misc": widgetsMiscTechnologyDefinitions,
	"domain-parking": domainParkingTechnologyDefinitions,
	"fundraising-donations": fundraisingDonationsTechnologyDefinitions,
} as const satisfies Partial<Record<CategoryId, readonly TechnologyDefinition[]>>;

const baseGeneratedTechnologyDefinitions: readonly TechnologyDefinition[] = Object.values(technologyDefinitionsByCategory).flat();

export const generatedTechnologyDefinitions = mergeTechnologyDefinitions(baseGeneratedTechnologyDefinitions);

function mergeTechnologyDefinitions(definitions: readonly TechnologyDefinition[]): TechnologyDefinition[] {
	const merged = new Map<string, TechnologyDefinition>();

	for (const definition of definitions) {
		const existing = merged.get(definition.id);
		if (!existing) {
			merged.set(definition.id, {
				...definition,
				categories: [...definition.categories],
				rules: [...definition.rules],
				...(definition.implies ? { implies: [...definition.implies] } : {}),
				...(definition.requires ? { requires: [...definition.requires] } : {}),
				...(definition.excludes ? { excludes: [...definition.excludes] } : {}),
				...(definition.relationships ? { relationships: [...definition.relationships] } : {}),
			});
			continue;
		}

		const implies = mergeOptionalStrings(existing.implies, definition.implies);
		const requires = mergeOptionalStrings(existing.requires, definition.requires);
		const excludes = mergeOptionalStrings(existing.excludes, definition.excludes);
		const metadata = mergeMetadata(existing.metadata, definition.metadata);
		// The first fragment owns the display identity. Later fragments only fill
		// fields it left empty, so a CPE or icon authored once is not lost.
		const description = existing.description ?? definition.description;
		const icon = existing.icon ?? definition.icon;
		const versioning = existing.versioning ?? definition.versioning;
		const component = existing.component ?? definition.component;
		merged.set(definition.id, {
			...existing,
			...(description ? { description } : {}),
			...(icon ? { icon } : {}),
			...(metadata ? { metadata } : {}),
			...(versioning ? { versioning } : {}),
			...(component ? { component } : {}),
			categories: uniqueValues([...existing.categories, ...definition.categories]),
			rules: mergeRules(existing.rules, definition.rules),
			...(implies ? { implies } : {}),
			...(requires ? { requires } : {}),
			...(excludes ? { excludes } : {}),
			...(definition.relationships
				? { relationships: [...(existing.relationships ?? []), ...definition.relationships] }
				: {}),
		});
	}

	return Array.from(merged.values());
}

function mergeRules(existingRules: readonly DetectionRule[], incomingRules: readonly DetectionRule[]): DetectionRule[] {
	const signatures = new Set(existingRules.map(ruleSignature));
	const merged = [...existingRules];

	for (const rule of incomingRules) {
		const signature = ruleSignature(rule);
		if (signatures.has(signature)) {
			continue;
		}
		signatures.add(signature);
		merged.push(rule);
	}

	return merged;
}

/** Merge descriptive metadata without discarding a later fragment's CPE, pricing, or booleans. */
function mergeMetadata(
	existing: TechnologyDefinition['metadata'],
	incoming: TechnologyDefinition['metadata'],
): TechnologyDefinition['metadata'] {
	if (!existing) return incoming;
	if (!incoming) return existing;
	const saas = existing.saas ?? incoming.saas;
	const oss = existing.oss ?? incoming.oss;
	const cpe = existing.cpe ?? incoming.cpe;
	const pricing = mergeOptionalStrings(existing.pricing, incoming.pricing);
	return {
		...(saas !== undefined ? { saas } : {}),
		...(oss !== undefined ? { oss } : {}),
		...(pricing ? { pricing } : {}),
		...(cpe ? { cpe } : {}),
	};
}

function mergeOptionalStrings(
	existing: readonly string[] | undefined,
	incoming: readonly string[] | undefined,
): string[] | undefined {
	if (!existing?.length && !incoming?.length) {
		return undefined;
	}
	return uniqueValues([...(existing ?? []), ...(incoming ?? [])]);
}

function uniqueValues<T>(values: readonly T[]): T[] {
	return Array.from(new Set(values));
}

function ruleSignature(rule: DetectionRule): string {
	const pattern = 'pattern' in rule && rule.pattern ? `${rule.pattern.source}/${rule.pattern.flags}` : '';
	const valuePattern = 'valuePattern' in rule && rule.valuePattern ? `${rule.valuePattern.source}/${rule.valuePattern.flags}` : '';
	const keyPattern = 'keyPattern' in rule && rule.keyPattern ? `${rule.keyPattern.source}/${rule.keyPattern.flags}` : '';
	const hrefPattern = 'hrefPattern' in rule && rule.hrefPattern ? `${rule.hrefPattern.source}/${rule.hrefPattern.flags}` : '';
	const typePattern = 'typePattern' in rule && rule.typePattern ? `${rule.typePattern.source}/${rule.typePattern.flags}` : '';
	const hreflangPattern = 'hreflangPattern' in rule && rule.hreflangPattern ? `${rule.hreflangPattern.source}/${rule.hreflangPattern.flags}` : '';
	const mediaPattern = 'mediaPattern' in rule && rule.mediaPattern ? `${rule.mediaPattern.source}/${rule.mediaPattern.flags}` : '';

	return JSON.stringify({
		kind: rule.kind,
		pattern,
		valuePattern,
		keyPattern,
		hrefPattern,
		typePattern,
		hreflangPattern,
		mediaPattern,
		selector: 'selector' in rule ? rule.selector : undefined,
		attribute: 'attribute' in rule ? rule.attribute : undefined,
		property: 'property' in rule ? rule.property : undefined,
		key: 'key' in rule ? rule.key : undefined,
		rel: 'rel' in rule ? rule.rel : undefined,
		as: 'as' in rule ? rule.as : undefined,
		recordType: 'recordType' in rule ? rule.recordType : undefined,
		area: 'area' in rule ? rule.area : undefined,
	});
}
