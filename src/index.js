/** Public programmatic surface. */
export { analyse, validName, clearCache } from './sources.js';
export { audit, LockfileError } from './audit.js';
export { parseLockfile } from './lockfile.js';
export {
  scorePackage, scoreRadius, bandFor, confidenceFor, verdictFor,
  BANDS, VERDICTS, IMPACT_WEIGHTS, LIKELIHOOD_WEIGHTS, WEIGHTS,
} from './score.js';
export { readWatchlist, saveWatchlist, runWatchPass, diff } from './watch.js';