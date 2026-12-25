import { evalConfig } from './config.js';

export default evalConfig('offline', ['tests/evals/*.test.ts'], 30_000);
