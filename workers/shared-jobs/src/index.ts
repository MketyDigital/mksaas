// Keep disabled Functions imports free of application environment validation.
// Azure registers triggers synchronously when the worker is enabled.
if (process.env.MKETY_SHARED_JOB_FUNCTIONS_ENABLED === 'true') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Azure trigger registration must be synchronous.
  const { registerConfiguredSharedJobs } = require('./register') as typeof import('./register');
  registerConfiguredSharedJobs();
}
