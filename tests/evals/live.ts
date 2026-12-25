import { DefaultAzureCredential } from '@azure/identity';
import { AzureAI } from '../../src/ai.js';
import { loadConfig } from '../../src/config.js';
import { elapsed, telemetry } from '../../src/telemetry.js';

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

let credential: DefaultAzureCredential | undefined;
/**
 * One Responses API call for the agent eval (this deployment supports function tools with reasoning only there).
 * Same auth rule as AzureAI: an API key when configured, otherwise Entra ID. Every attempt is one ai.call event,
 * including authentication, timeout and decoding failures.
 */
export async function respond(request: Record<string, unknown>) {
  const model = process.env.AGENT_EVAL_DEPLOYMENT || process.env.AZURE_OPENAI_CHAT_DEPLOYMENT!;
  const endpoint = process.env.AZURE_OPENAI_ENDPOINT?.replace(/\/$/, '') + '/openai/v1/responses';
  const start = performance.now();
  let status: number | undefined, body: any, ok = false;
  try {
    const key = process.env.AZURE_OPENAI_API_KEY;
    const auth: Record<string, string> = key ? { 'api-key': key }
      : { Authorization: `Bearer ${(await (credential ??= new DefaultAzureCredential()).getToken('https://cognitiveservices.azure.com/.default'))!.token}` };
    const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth },
      body: JSON.stringify({ model, max_output_tokens: 8000, ...request }), signal: AbortSignal.timeout(120_000) });
    status = response.status;
    body = await response.json();
    if (!response.ok) throw Error(`Agent model request failed (${response.status}): ${JSON.stringify(body.error ?? body).slice(0, 500)}`);
    // A 200 can still be failed or incomplete, or carry only reasoning; the agent then produced nothing to act on.
    if (body.status !== 'completed') throw Error(`Agent model response ${body.status ?? 'without a status'}: ${JSON.stringify(body.incomplete_details ?? body.error ?? null)}`);
    if (!body.output?.some((item: { type: string }) => item.type === 'message' || item.type === 'function_call')) throw Error('Agent model response has no message or tool call.');
    ok = true;
    return body as { id: string; output: any[] };
  } finally {
    telemetry.event('ai.call', { props: { kind: 'agent', model, ok, http_status: status, finish_reason: body?.status, error_code: ok ? undefined : 'ai_unavailable' },
      metrics: { duration_ms: elapsed(start), prompt_tokens: body?.usage?.input_tokens, completion_tokens: body?.usage?.output_tokens, reasoning_tokens: body?.usage?.output_tokens_details?.reasoning_tokens } });
  }
}
