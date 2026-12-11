import type { DetectionRule, VersionExtraction } from '../../packages/registry/rules.ts';
import type { TechnologyDefinition } from '../../packages/registry/types.ts';

/** Inspect fields across the authored rule union without pretending every kind has them. */
type Fields<T> = { [K in T extends T ? keyof T : never]?: T extends T ? K extends keyof T ? T[K] : never : never };
/** Audits compare optional fields without executing rules. The package owns their value types. */
export type Rule = Omit<Fields<DetectionRule>, 'kind' | 'version'> & Pick<DetectionRule, 'kind'> & { version?: Fields<VersionExtraction> };
/** Generated catalog entries retain the package contract and the inspection view of rules. */
export type Technology = Omit<TechnologyDefinition, 'rules'> & { rules: Rule[] };
/** Intelligence uses tags and supports versioned relationship targets. */
export type Target = string | { id: string; version?: unknown };
export type Intelligence = Omit<Technology, 'categories' | 'implies' | 'requires' | 'excludes'> & {
 tags: string[];
 category: string;
 implies?: Target[];
 requires?: Target[];
 excludes?: Target[];
 profile?: Record<string, unknown>;
};
/** The build-generated module is imported by URL; these are the fields the audits consume. */
export type Sources = {
 technologies: Technology[];
 compileTechnologyRegistry(input: { technologies: Technology[]; sourceKind: 'typescript-definition' }): {
  technologies: readonly unknown[];
  matcherIndex: { ruleCount: number };
  diagnostics: Array<{ severity: string; code: string }>;
 };
};
/** One catalog fragment retains its owning folder for duplicate identity reports. */
export type Fragment = { folder: string; entry: { id: string } };
/** Field changes retain either list differences or the exact prior and next scalar. */
export type Change = { id: string } & Partial<Record<'rules' | 'implies' | 'requires' | 'excludes' | 'categories', { added: string[]; removed: string[] }>> & Partial<Record<'name' | 'website' | 'description' | 'icon' | 'cpe' | 'metadata' | 'versioning', { from: string | null; to: string | null }>>;
