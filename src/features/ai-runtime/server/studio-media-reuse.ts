import { createHash } from 'node:crypto';

import type { ContractScope, createProductContractService } from '@/features/product-contracts/server/service';
import type { createMediaDerivationReuse, MediaDerivationProfile } from '@/shared/infrastructure/media-derivation-reuse';
import type { ArtifactScope } from '@/shared/infrastructure/private-artifacts';

type Ledger = Pick<ReturnType<typeof createProductContractService>, 'access' | 'chargeReusedService'>;
type Tariff =
  | { kind: 'included'; rateVersion: string }
  | { kind: 'per-service'; rateVersion: string; amountMinor: bigint };

/** Call after authorizing the Studio seat, project, source rights and retention. */
export async function reuseStudioMedia(input: {
  ledger: Ledger;
  lookup: ReturnType<typeof createMediaDerivationReuse>;
  contract: ContractScope;
  contractId: string;
  scope: ArtifactScope;
  sourceId: string;
  profile: MediaDerivationProfile;
  capability: string;
  operationKey: string;
  tariff: Tariff;
  signal: AbortSignal;
}) {
  const { contract, contractId, scope, capability, signal, tariff } = input;
  if (scope.product !== 'studio' || contract.productKey !== 'studio' || scope.tenantId !== contract.tenantId ||
    !/^[a-zA-Z0-9:_-]{1,128}$/.test(input.operationKey)) throw new Error('Studio reuse scope unavailable.');
  const entitlement = await input.ledger.access(contract, contractId);
  if (!entitlement?.capabilities.includes(capability) || entitlement.rateVersion !== tariff.rateVersion) {
    throw new Error('Studio reuse entitlement or tariff unavailable.');
  }
  const result = await input.lookup(scope, input.sourceId, input.profile, signal);
  if (result.status !== 'reused') return result;
  signal.throwIfAborted();
  if (tariff.kind === 'included') {
    const current = await input.ledger.access(contract, contractId);
    if (current?.rateVersion !== tariff.rateVersion || !current.capabilities.includes(capability)) {
      throw new Error('Studio reuse entitlement or tariff unavailable.');
    }
  } else {
    const digest = (values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
    await input.ledger.chargeReusedService(contract, contractId, {
      requestKey: 'reuse:' + digest([scope.projectId, input.operationKey]),
      resultFingerprint: digest([result.jobId, result.artifact.revision.revisionId, result.artifact.sha256]),
      capability, rateVersion: tariff.rateVersion, amountMinor: tariff.amountMinor,
    });
  }
  signal.throwIfAborted();
  return result;
}
