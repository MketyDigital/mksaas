import { createStudioCpuRenderWorkerRegistration } from './studio-cpu-render-registration';

describe('createStudioCpuRenderWorkerRegistration', () => {
  const oldEnabled = process.env.MKETY_STUDIO_CPU_RENDER_ENABLED;
  const oldIdentity = process.env.MKETY_STUDIO_STORAGE_CLIENT_ID;

  afterEach(() => {
    if (oldEnabled === undefined) delete process.env.MKETY_STUDIO_CPU_RENDER_ENABLED;
    else process.env.MKETY_STUDIO_CPU_RENDER_ENABLED = oldEnabled;
    if (oldIdentity === undefined) delete process.env.MKETY_STUDIO_STORAGE_CLIENT_ID;
    else process.env.MKETY_STUDIO_STORAGE_CLIENT_ID = oldIdentity;
  });

  test('does not register CPU rendering by default', () => {
    delete process.env.MKETY_STUDIO_CPU_RENDER_ENABLED;
    expect(createStudioCpuRenderWorkerRegistration({} as never)).toBeNull();
  });

  test('requires a durable commercial admission adapter before enabling dispatch', () => {
    process.env.MKETY_STUDIO_CPU_RENDER_ENABLED = 'true';
    delete process.env.MKETY_STUDIO_STORAGE_CLIENT_ID;
    expect(() => createStudioCpuRenderWorkerRegistration({} as never)).toThrow(
      'Studio CPU render commercial admission unavailable.',
    );
  });

  test('requires the dedicated Studio storage identity after admission is supplied', () => {
    process.env.MKETY_STUDIO_CPU_RENDER_ENABLED = 'true';
    delete process.env.MKETY_STUDIO_STORAGE_CLIENT_ID;
    const admission = { reserve: jest.fn() };
    expect(() => createStudioCpuRenderWorkerRegistration({} as never, admission as never)).toThrow(
      'Dedicated Studio storage identity unavailable.',
    );
  });
});
