import type { Session } from './webdriver/session.ts';
import type * as schedule from './stress/schedule.ts';

/** An extension-page exchange uses the WebDriver owner's endpoint-specific response contract. */
export type Extension = (body: string, ...args: unknown[]) => ReturnType<Session['execAsync']>;
/** Evidence is printed and persisted without a fixed browser-specific field list. */
export type Detail = Record<string, unknown> & { tabId?: number; tabIds?: number[] };
/** Every scenario retains an explicit verdict or an inconclusive result and its accompanying evidence. */
export type Result = { scenario: string; pass: boolean | null } & Detail;
export type RecordResult = (scenario: string, pass: boolean | null, details: Detail) => void;
/** Browser-provided identities used by the scenario and stress models. */
export type Tab = { id: number; windowId: number; url?: string; active?: boolean; incognito?: boolean; pinned?: boolean };
/** Optional capabilities belong to the browser driver that implements them. */
export type Hooks = {
 backgroundState?: () => Promise<string>;
 memory?: () => Promise<Array<{ pid: number; residentMiB?: number }>>;
 toggleSidebar?: (index: number) => Promise<unknown>;
 undoCloseTab?: () => Promise<unknown>;
 privateWindows?: boolean;
 openExtensionTab?: (path: string, type?: string) => Promise<string>;
 ensureControl?: () => Promise<void>;
 reinstall?: () => Promise<void>;
 restrictedUrls?: string[];
};
/** Inputs are acquired before scenarios run; missing fixture tabs fail with their own diagnostic. */
export type Context = {
 origin: string;
 installedAt: number;
 wpTab?: Tab;
 preinstallTab?: Tab;
 want: (name: string) => boolean;
 idleMs: number;
 stressRounds: number;
 stress: schedule.Options;
 hooks: Hooks;
 hostAccess?: boolean;
 closeMidScanRequired?: boolean;
};
/** Bounded journal projection read by the scenario report. */
export type Event = { t: number; tabId?: number; surface: string; level: string; event?: string; code?: string; message?: string; stats?: string };
/** The tab may disappear while state is read; its persisted observations remain available. */
export type State = { url?: string; status?: string; active?: boolean; badge?: string; names: string[]; snapshotUrl?: string; events: Event[] };
