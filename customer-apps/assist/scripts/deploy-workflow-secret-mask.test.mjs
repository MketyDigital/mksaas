import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(new URL("../../../.github/workflows/mkety-assist-deploy.yml", import.meta.url), "utf8");
const secretStep = workflow.match(/- name: Normalize Telegram webhook secret([\s\S]*?)(?=\n      - name: )/);

test("Luna deployment preflight permits only a fully migrated idempotent retry", () => {
  assert.match(workflow,/solTargets<1 && \(solReferences!==0 \|\| existingLunaPrimaries<1\)/);
  assert.match(workflow,/expectedLunaPrimaries=solTargets\+existingLunaPrimaries/);
  assert.match(workflow,/EXPECTED_LUNA_PRIMARIES/);
  assert.match(workflow,/lunaPrimaries!==expected/);
});

test("derived Telegram webhook secret is rotated per run and masked before export", () => {
  assert.ok(secretStep, "Telegram webhook secret normalization step exists");
  const body = secretStep[1];
  assert.match(body, /printf '%s:%s:%s' "\$MKETY_ASSIST_TELEGRAM_AUTH_WEBHOOK_SECRET" "\$GITHUB_RUN_ID" "\$GITHUB_RUN_ATTEMPT"/);
  assert.match(body, /echo "::add-mask::\$safe_secret"/);
  assert.ok(body.indexOf("::add-mask::") < body.indexOf("GITHUB_ENV"), "mask is registered before the secret reaches later steps");
});

test("Growth first-install recovery point and disabled-state checks gate deployment",()=>{
 const pre=workflow.indexOf("- name: Record first Growth migration recovery bookmark"),apply=workflow.indexOf("- name: Apply Assist D1 migrations"),post=workflow.indexOf("- name: Verify Growth is disabled on initial migration"),deploy=workflow.indexOf("run: npx wrangler deploy --config wrangler.deploy.jsonc");
 assert.ok(pre>=0&&pre<apply&&apply<post&&post<deploy);
 assert.match(workflow.slice(pre,apply),/wrangler d1 time-travel info DB/);
 assert.match(workflow.slice(pre,apply),/refusing first Growth migration/);
 assert.match(workflow.slice(post,deploy),/first_install == 'true'/);
 assert.match(workflow.slice(post,deploy),/growth_campaigns_enabled<>0/);
 assert.match(workflow.slice(post,deploy),/growth_assistant_policies WHERE enabled<>0/);
 assert.match(workflow.slice(post,deploy),/growth_campaigns WHERE status='active'/);
 assert.ok(!workflow.includes("wrangler d1 time-travel restore"));
});
