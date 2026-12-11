import type { Detail, Tab } from '../types.ts';
/** Browser identities and document expectations retained for deterministic replay. */
export type ModelTab = Omit<Tab, 'windowId'> & { label: string; windowLabel: string; private: boolean; extras: string[] };
export type ModelWindow = { label: string; id: number; private: boolean };
/** Persisted top-frame observations belong to the document URL and revision shown here. */
export type Snapshot = { url?: string; names: string[]; status?: string; updatedAt: number; revision?: number; documentId?: string; frameId?: number };
export type ObservedTab = Tab & { status?: string; badge?: string; snaps: Snapshot[] };
/** A journal projection preserves source identity and timing for post-close work checks. */
export type Journal = { t: number; surface: string; level: string; tabId?: number; message?: string; event?: string; code?: string; props?: string; errorMessage?: string; reason?: string };
/** Actions and failures retain extensible evidence while known identity fields stay typed. */
export type Step = Detail & { n: number; t: number; action: string };
export type Failure = Detail & { invariant: string; seed: number; t: number; journal?: string[] };
export type Memory = { label: string; t: number; residentMiB?: number; processes: unknown };
export type Info = { actionErrors: Record<string, number>; counts: Record<string, number>; disrupted: Record<string, number>; lateMissing: unknown[]; privateResults: unknown[]; idle: unknown[]; memory: Memory[] };
/** State that must drain or belong to an open, non-private browser identity. */
export type Leftovers = { storageKiB: number; unreadableKeys: string[]; sessionKeys: string[]; activeJobs: Job[]; closedJobs: Job[]; privateHits: Array<{ key: string }>; work: Array<{ id: string; kind: string; state: string; tabId: number; private: boolean }> };
type Job = { jobId: string; tabId: number; status: string; reason?: string; updatedAt?: number };
/** Settlement reports one final verdict per visited tab and the final persistence sweep. */
export type Summary = { activityEnded: number; finalTabs: Array<{ tabId: number; url?: string; verdict: string; tookMs: number }>; drainMs: number; leftovers: Leftovers; scanning: boolean; memoryStart?: number };
