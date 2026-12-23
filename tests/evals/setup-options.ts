/** Shared by the worker setup and the reporter (main process). */
export const telemetryOptions = () => ({
  connectionString: process.env.APPLICATIONINSIGHTS_CONNECTION_STRING || undefined,
  resourceId: process.env.APPLICATIONINSIGHTS_RESOURCE_ID || undefined,
  authentication: process.env.APPLICATIONINSIGHTS_AUTHENTICATION_STRING,
  content: process.env.TELEMETRY_CONTENT !== 'false',
  role: 'personal-memory-evals',
  console: false
});

export const suiteOf = (file: string) => file.split('/').pop()!.replace(/\.(test|eval)\.ts$/, '');
