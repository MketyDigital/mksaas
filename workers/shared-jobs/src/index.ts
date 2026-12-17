import { startSharedJobFunctions } from './start';

if (process.env.MKETY_SHARED_JOB_FUNCTIONS_ENABLED === 'true') {
  startSharedJobFunctions(new Map());
}
