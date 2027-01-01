import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isCustomerPaymentPath, customerPaymentErrorMessage, protectCustomerPaymentResponse } from "../src/payments/customer-errors.ts";
test("customer checkout errors strip all raw provider diagnostics", async () => {
  const response = await protectCustomerPaymentResponse("/api/billing/topup/start", Response.json({error:"nowpayments_checkout_failed",message:"HTTP 404 secret upstream",providerStatus:404,providerCode:"NOT_FOUND",reference:"ASSIST-private"}, {status:502}));
  assert.equal(response.status,502);
  const body=await response.json();
  assert.deepEqual(Object.keys(body).sort(),["error","message"]);
  assert.match(body.error,/unable to open the payment checkout/);
  assert.doesNotMatch(JSON.stringify(body),/404|NOT_FOUND|secret|ASSIST-private|nowpayments_checkout_failed/);
});
test("known validation remains helpful and operator routes remain separate", async () => {
  assert.match(customerPaymentErrorMessage("/api/billing/credit-quote","invalid_credit_amount",400),/valid amount/);
  assert.match(customerPaymentErrorMessage("/api/billing/payment/verify","provider_payment_id_required",400),/payment ID/);
  assert.equal(isCustomerPaymentPath("/api/ops/payment/verify"),false);
  assert.equal(isCustomerPaymentPath("/api/payment/nowpayments/webhook"),false);
  assert.equal(isCustomerPaymentPath("/api/growth/analytics/payment-links/test/pay"),true);
  const original=Response.json({checkoutId:"chk_example"},{status:201});
  assert.equal(await protectCustomerPaymentResponse("/api/billing/topup/start",original),original);
});
test("customer portal only uses safe payment messages; operator API is unchanged", async () => {
  const ui=await readFile(new URL("../src/ui.ts",import.meta.url),"utf8");
  const index=await readFile(new URL("../src/index.ts",import.meta.url),"utf8");
  assert.match(ui,/if\(payment\)throw new Error\(typeof j.message/);
  assert.match(index,/protectCustomerPaymentResponse\(url.pathname, await handleCustomerApi/);
  assert.match(index,/console.warn\("assist_nowpayments_invoice_failed"/);
});
