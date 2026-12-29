import { runWorkspaceGuestTask } from '../../src/shared/sandbox/workspace-guest-runner';

const args = process.argv.slice(2);
if (args.length !== 1) {
  process.exitCode = 1;
} else {
  try { await runWorkspaceGuestTask(args[0]); }
  catch { console.error('Sandbox runner task failed.'); process.exitCode = 1; }
}
