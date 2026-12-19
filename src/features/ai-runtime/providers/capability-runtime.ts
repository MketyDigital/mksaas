import {
  assertCapabilityRoute,
  type CapabilityProgress,
  capabilityRequestSchema,
  type SharedCapabilityAdapter,
  type SharedCapabilityRequest,
  type SharedCapabilityResult,
} from './capability-contracts';

type Scope = SharedCapabilityRequest['scope'];
type BillingMode = 'sponsored' | 'managed' | 'byok';

interface CapabilityAdmission {
  beginDispatch?(): Promise<void>;
  complete(result: SharedCapabilityResult): Promise<void>;
  reconcile(details: { dispatched: boolean; receipt?: SharedCapabilityResult['receipt'] }): Promise<void>;
}

/** Resolve and claim through server-owned dependencies. Never retry an ambiguous dispatch. */
export async function executeScopedCapability(input: {
  request: unknown;
  scope: Omit<Scope, 'idempotencyKey'>;
  routeId: string;
  billingMode: BillingMode;
  signal: AbortSignal;
  progress?: (event: CapabilityProgress) => void;
  resolve(routeId: string, scope: Scope): Promise<SharedCapabilityAdapter | null>;
  admit(request: SharedCapabilityRequest, adapter: SharedCapabilityAdapter): Promise<CapabilityAdmission>;
}): Promise<SharedCapabilityResult> {
  const request = capabilityRequestSchema.parse(input.request);
  const { product, tenantId, projectId } = request.scope;
  if (product !== input.scope.product || tenantId !== input.scope.tenantId || projectId !== input.scope.projectId) {
    throw new Error('Capability request is outside the authorized project.');
  }
  input.signal.throwIfAborted();
  if (request.capability === 'language' && request.search === 'separate') {
    throw new Error('Separate search must be admitted as its own capability.');
  }
  const adapter = await input.resolve(input.routeId, request.scope);
  if (!adapter || adapter.route.id !== input.routeId) throw new Error('Capability route is unavailable.');
  assertCapabilityRoute(request, adapter.route, {
    sponsoredOnly: input.billingMode === 'sponsored',
    testFixtureAllowed: false,
  });
  if ((input.billingMode === 'byok') !== (adapter.route.billingClass === 'byok')) {
    throw new Error('Capability billing mode does not match the selected route.');
  }
  input.signal.throwIfAborted();
  const admission = await input.admit(request, adapter);
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(60_000)]);
  let dispatched = false;
  let verifiedReceipt: SharedCapabilityResult['receipt'] | undefined;
  let result: SharedCapabilityResult;
  try {
    signal.throwIfAborted();
    await admission.beginDispatch?.();
    signal.throwIfAborted();
    dispatched = true;
    result = input.progress ? await adapter.execute(request, signal, input.progress) : await adapter.execute(request, signal);
    const { receipt, output } = result;
    const route = adapter.route;
    if (
      output.capability !== request.capability ||
      receipt.routeId !== route.id ||
      receipt.provider !== route.provider ||
      receipt.deployment !== route.deployment ||
      receipt.version !== route.version
    ) {
      throw new Error('Capability receipt does not match the admitted route.');
    }
    // The admission service persists unknown usage for reconciliation rather than charging zero.
    verifiedReceipt = receipt;
    await admission.complete(result);
  } catch (error) {
    await admission.reconcile({ dispatched, receipt: verifiedReceipt });
    throw error;
  }
  // A disconnected caller must not see a result, but known usage still settles.
  signal.throwIfAborted();
  return result;
}
