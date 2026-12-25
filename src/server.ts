import { loadConfig } from './config.js';
import { telemetry } from './telemetry.js';

const config=loadConfig();
// Start before loading HTTP, Express and Cosmos modules so their calls are instrumented.
// An observability outage must not take memory serving offline.
await telemetry.start({connectionString:config.APPLICATIONINSIGHTS_CONNECTION_STRING,resourceId:config.APPLICATIONINSIGHTS_RESOURCE_ID,
  authentication:config.APPLICATIONINSIGHTS_AUTHENTICATION_STRING,content:config.TELEMETRY_CONTENT==='true',role:'personal-memory-mcp'})
  .catch(error=>console.error(`Telemetry disabled: ${error instanceof Error?error.message:error}`));
const [{ Database },{ AzureAI },{ MemoryService },{ createApp }]=await Promise.all([
  import('./db.js'),import('./ai.js'),import('./memory.js'),import('./app.js')
]);
const database=new Database(config.cosmos);
await database.initialize();
const memory=new MemoryService(database,new AzureAI(config),config.EMBEDDING_VERSION);
const port=Number(process.env.FUNCTIONS_CUSTOMHANDLER_PORT??config.PORT);
const server=createApp(config,memory).listen(port,config.AUTH_MODE==='development'?'127.0.0.1':'0.0.0.0',()=>console.log(`Personal memory listening on port ${port}`));
async function stop() {server.close();await telemetry.flush();await database.close();}
process.on('SIGINT',()=>void stop());
process.on('SIGTERM',()=>void stop());
