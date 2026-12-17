'use server';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';

import { type ContractScope, createProductContractService } from './service';

export async function createProductContract(opsTenant: string, tenantId: string, product: ContractScope['productKey'], key: string, terms: unknown) {
  return withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(opsTenant);
    const service = createProductContractService(database);
    const scope = await service.openEngagement(tenantId, product, key);
    const draft = await service.draft(scope, actor.userId, terms);
    return { scope, id: draft.id, hash: draft.termsSha256 };
  });
}

export async function updateProductContract(opsTenant: string, scope: ContractScope, contractId: string,
  action: 'offer' | 'provision' | 'suspend') {
  return withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(opsTenant);
    const service = createProductContractService(database);
    switch (action) {
      case 'offer': return service.offer(scope, contractId, actor.userId);
      case 'provision': return service.provision(scope, contractId, actor.userId);
      case 'suspend': return service.suspend(scope, contractId, actor.userId);
      default: throw new Error('Invalid contract action.');
    }
  });
}

/** Internal approval is a separate privileged action, not part of the quote. */
export async function approveProductProviderCostPolicy(opsTenant: string, scope: ContractScope, contractId: string, limitUsdMicros: string) {
  return withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(opsTenant);
    await createProductContractService(database).approveProviderCostPolicy(scope, contractId, actor.userId, limitUsdMicros);
  });
}
