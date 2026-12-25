import { defineConfig } from 'vitest/config';
// Offline eval files also run in `npm test`; they get the same Cosmos DB block as `npm run eval`.
export default defineConfig({test:{testTimeout:30000,hookTimeout:30000,fileParallelism:false,projects:[
  {extends:true,test:{name:'unit',include:['tests/**/*.test.ts'],exclude:['tests/evals/**','**/node_modules/**']}},
  {extends:true,test:{name:'evals',include:['tests/evals/*.test.ts'],setupFiles:['tests/evals/no-cosmos.ts']}}
]}});
