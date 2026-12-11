import { WebDriverError } from './webdriver/protocol.ts';

/** Keep the original stack and post-cleanup diagnostics when a native owner fails. */
export function details(error: unknown): { error: string; diagnostics?: unknown } {
 if (!(error instanceof Error)) return { error: String(error) };
 return { error: error.stack ?? error.message, ...('diagnostics' in error ? { diagnostics: error.diagnostics } : {}) };
}

/** Normalize native and protocol failures without losing the driver's remote message. */
export function remote(error: unknown): { error: string; message?: string } {
 if (error instanceof WebDriverError) return { error: String(error.webdriver.error ?? error.message), message: error.webdriver.message === undefined ? undefined : String(error.webdriver.message) };
 return { error: error instanceof Error ? error.message : String(error) };
}
