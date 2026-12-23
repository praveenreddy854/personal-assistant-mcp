import { AzureAI } from '../../src/ai.js';
import { loadConfig } from '../../src/config.js';

/** Live Azure model client for evals. Uses AZURE_OPENAI_API_KEY when set, otherwise Entra ID (DefaultAzureCredential). */
export function liveAI() {
  const { AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_CHAT_DEPLOYMENT, AZURE_OPENAI_EMBEDDING_DEPLOYMENT, AZURE_OPENAI_API_KEY } = process.env;
  if (!AZURE_OPENAI_ENDPOINT || !AZURE_OPENAI_CHAT_DEPLOYMENT || !AZURE_OPENAI_EMBEDDING_DEPLOYMENT) {
    throw Error('Set AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_CHAT_DEPLOYMENT and AZURE_OPENAI_EMBEDDING_DEPLOYMENT for live evals.');
  }
  return new AzureAI(loadConfig({
    NODE_ENV: 'test', PUBLIC_URL: 'http://localhost', COSMOS_ENDPOINT: 'http://localhost:8081',
    AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_CHAT_DEPLOYMENT, AZURE_OPENAI_EMBEDDING_DEPLOYMENT, AZURE_OPENAI_API_KEY
  }));
}

export const timezone = 'America/New_York';
