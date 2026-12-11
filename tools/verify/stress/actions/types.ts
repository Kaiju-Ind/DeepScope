import type { Extension, Hooks } from '../../types.ts';
import type * as schedule from '../schedule.ts';
import type * as models from '../model.ts';
import type * as documents from '../pages.ts';
import type * as reports from '../report.ts';

/** Every action owner borrows the same replay state; callers retain all lifetime ownership. */
export type Context = {
 ext: Extension;
 control: { windowId: number };
 plan: ReturnType<typeof schedule.plan>;
 random: ReturnType<typeof schedule.random>;
 model: ReturnType<typeof models.create>;
 pages: ReturnType<typeof documents.create>;
 report: ReturnType<typeof reports.create>;
 hooks: Hooks;
 call: (action: string, body: string, ...args: unknown[]) => ReturnType<Extension>;
};
