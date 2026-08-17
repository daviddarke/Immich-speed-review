/**
 * Runs every suite against the mock Immich and reports one tally.
 *
 * Requires a production build (`npm run build`); `npm test` does that for you.
 * Exits non-zero if any check fails, so it works in CI.
 */
import { stopAll, tally, fail } from './lib/harness.mjs';
import { run as runApi } from './api.test.mjs';
import { run as runResilience } from './resilience.test.mjs';

const suites = [
	['API behaviour', runApi],
	['Resilience and disposability', runResilience]
];

for (const [name, run] of suites) {
	console.log(`\n=== ${name} ===`);
	try {
		await run();
	} catch (error) {
		fail(`${name} suite crashed`, error.message);
		console.error(error);
	} finally {
		// Never leave a stray child process holding a port.
		stopAll();
	}
}

const { passes, failures } = tally();
console.log(
	`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`} — ${passes} passed, ${failures} failed`
);
process.exit(failures === 0 ? 0 : 1);
