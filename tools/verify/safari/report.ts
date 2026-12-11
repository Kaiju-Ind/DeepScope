import { writeFileSync } from 'node:fs';
import type { Detail, Result } from '../types.ts';

/** Retain static results before browser acquisition and append final browser results after cleanup. */
export function create(path: string, browserResults: () => Result[]) {
 const results: Result[] = [];
 /** Static artifact checks remain distinguishable from browser acceptance in the saved report. */
 function record(scenario: string, pass: boolean | null, details: Detail) {
  results.push({ scenario, pass, ...details });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${scenario} ${JSON.stringify(details).slice(0, 600)}`);
 }
 /** Write every observed result once cleanup has completed; explicit interruption status takes precedence. */
 function finish(code?: number) {
  const all = [...results, ...browserResults()];
  writeFileSync(path, JSON.stringify(all, null, 2));
  console.log(`results: ${path}`);
  process.exitCode = code ?? (all.some((result) => result.pass === false) ? 1 : 0);
 }
 return { record, finish };
}
