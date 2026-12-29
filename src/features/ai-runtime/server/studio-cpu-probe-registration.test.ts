import { createStudioCpuProbeWorkerRegistration } from './studio-cpu-probe-registration';

describe('createStudioCpuProbeWorkerRegistration', () => {
  const oldFlag = process.env.MKETY_STUDIO_CPU_PROBE_WORKER_ENABLED;
  const oldIdentity = process.env.MKETY_STUDIO_STORAGE_CLIENT_ID;

  afterEach(() => {
    if (oldFlag === undefined) delete process.env.MKETY_STUDIO_CPU_PROBE_WORKER_ENABLED;
    else process.env.MKETY_STUDIO_CPU_PROBE_WORKER_ENABLED = oldFlag;
    if (oldIdentity === undefined) delete process.env.MKETY_STUDIO_STORAGE_CLIENT_ID;
    else process.env.MKETY_STUDIO_STORAGE_CLIENT_ID = oldIdentity;
  });

  test('does not register the CPU probe handler by default', () => {
    delete process.env.MKETY_STUDIO_CPU_PROBE_WORKER_ENABLED;
    expect(createStudioCpuProbeWorkerRegistration({} as never)).toBeNull();
  });

  test('requires a dedicated storage identity before registering', () => {
    process.env.MKETY_STUDIO_CPU_PROBE_WORKER_ENABLED = 'true';
    delete process.env.MKETY_STUDIO_STORAGE_CLIENT_ID;
    expect(() => createStudioCpuProbeWorkerRegistration({} as never)).toThrow('Dedicated Studio storage identity unavailable.');
  });
});
