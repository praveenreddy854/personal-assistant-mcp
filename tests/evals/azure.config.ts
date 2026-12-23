import { evalConfig } from './config.js';

// Keep billable calls outside the default *.test.ts suite, even with Azure credentials set.
export default evalConfig('live', ['tests/evals/*.eval.ts'], 600_000);
