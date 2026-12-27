#!/usr/bin/env bash
# Read-only inventory. Do not set account defaults or print keys/secrets.
set -euo pipefail
sub=693b87c2-606b-4cd5-8ebb-3b8f36a1a9ad
az account show --subscription "$sub" --query '{id:id,state:state}' -o json
echo '=== Existing resources ==='
az resource list --subscription "$sub" --query '[].{name:name,type:type,group:resourceGroup,region:location}' -o table
echo '=== Current GPU environment profiles ==='
az containerapp env workload-profile list --subscription "$sub" -g mkety-ai-gpu-rg -n mkety-ai-gpu-env -o table
echo '=== Supported West US 3 profiles (availability, not quota) ==='
az containerapp env workload-profile list-supported --subscription "$sub" -l westus3 -o table
echo '=== Existing Foundry deployments ==='
az cognitiveservices account deployment list --subscription "$sub" -g mkety_group -n hello-3399-resource --query '[].{name:name,model:properties.model.name,version:properties.model.version,sku:sku.name,capacity:sku.capacity}' -o table
echo '=== Foundry usage ==='
az cognitiveservices account list-usage --subscription "$sub" -g mkety_group -n hello-3399-resource --query '[].{name:name.value,current:currentValue,limit:limit,unit:unit}' -o table
echo '=== Storage account posture ==='
az storage account list --subscription "$sub" --query '[].{name:name,group:resourceGroup,region:primaryLocation,sku:sku.name,sharedKey:allowSharedKeyAccess,publicBlob:allowBlobPublicAccess,network:publicNetworkAccess}' -o table
echo '=== Permanent registry/identity/job candidates ==='
az resource list --subscription "$sub" --query "[?type=='Microsoft.ContainerRegistry/registries' || type=='Microsoft.ManagedIdentity/userAssignedIdentities' || type=='Microsoft.App/jobs' || type=='Microsoft.App/sandboxGroups' || type=='Microsoft.VideoIndexer/accounts'].{name:name,type:type,group:resourceGroup,region:location}" -o table
