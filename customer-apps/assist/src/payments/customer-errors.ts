// Customer-facing funding responses must not expose provider errors or internal identifiers.
export function isCustomerPaymentPath(path: string): boolean {
  return path.startsWith("/api/billing/") || path.startsWith("/api/growth/analytics/payment-links/");
}
const safeMessages: Record<string, string> = {
  unauthorized: "Please sign in again to continue.",
  invalid_credit_amount: "Enter a valid amount between $1 and $100,000.",
  invalid_topup_amount: "Enter a valid amount between $1 and $100,000.",
  invalid_topup_credits: "Enter a valid MKredit amount.",
  invalid_funding_amount: "Enter an amount within the available funding range.",
  topups_not_enabled: "Additional MKredit purchases are not available for this workspace. Please contact support.",
  plan_already_current: "Your monthly funding is already up to date.",
  invalid_payment_currency: "Please choose an available payment currency.",
  payment_currency_unavailable: "That currency is unavailable. Please choose another.",
  currency_quote_unavailable: "That currency is temporarily unavailable. Please choose another.",
  provider_payment_id_required: "Enter the payment ID shown on your payment receipt.",
  payment_not_found: "We couldn't find that payment. Check your payment details.",
  payment_not_verifiable: "This payment cannot be verified right now. Please contact support if you have paid.",
  provider_reference_mismatch: "The payment details do not match. Check your receipt or contact support.",
  provider_amount_mismatch: "The payment details do not match. Check your receipt or contact support.",
  provider_currency_mismatch: "The payment details do not match. Check your receipt or contact support.",
  analytics_payment_already_pending: "A payment for this offer is already pending. Please check your payment history.",
  analytics_payment_already_pending_or_unavailable: "This payment offer is no longer available or already has a pending payment.",
  analytics_payment_link_unavailable: "This payment offer is no longer available. Please contact support.",
  analytics_payment_link_not_found: "We couldn't find this payment offer.",
  analytics_confirmation_required: "Please confirm the payment to continue.",
  analytics_insufficient_balance: "There is not enough MKredit in your balance.",
  funding_link_not_found: "We couldn't find this funding offer.",
  funding_link_unavailable: "This funding offer is no longer available. Please contact support.",
  funding_payment_pending: "A payment for this funding offer is already pending. Please check your payment history.",
  funding_confirmation_required: "Please confirm the funding payment to continue.",
  owner_required: "Only the workspace owner can complete this payment.",
};
export function customerPaymentErrorMessage(path: string, code: unknown, status: number): string {
  if (status === 401) return safeMessages.unauthorized;
  if (typeof code === "string" && Object.hasOwn(safeMessages, code)) return safeMessages[code];
  if (path.includes("/verify")) return "We couldn't verify your payment right now. Please try again shortly or contact support if you have already paid.";
  if (path.includes("quote") || path.endsWith("/credit-offer")) return "We couldn't calculate your funding amount right now. Please try again shortly.";
  if (path.endsWith("/checkouts")) return "We couldn't load your payment history right now. Please try again shortly.";
  return "We're unable to open the payment checkout right now. Please try again shortly or select another payment method.";
}
export async function protectCustomerPaymentResponse(path: string, response: Response): Promise<Response> {
  if (response.ok) return response;
  const body = await response.json().catch(() => null) as {error?: unknown} | null;
  const code = typeof body?.error === "string" && /^[a-z][a-z0-9_]{0,80}$/.test(body.error) ? body.error : "unclassified";
  if (response.status >= 500) console.warn("assist_customer_payment_error", {status:response.status, code});
  const message = customerPaymentErrorMessage(path, code, response.status);
  return Response.json({error:message, message}, {status:response.status, headers:{"cache-control":"no-store"}});
}
