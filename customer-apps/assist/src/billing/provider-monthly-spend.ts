// Same inclusive UTC month-start semantics as the original ledger SUM.
export const PROVIDER_MONTHLY_SPEND_SQL =
  "SELECT COALESCE(SUM(cost_micros),0) AS spent FROM provider_cost_monthly_totals WHERE customer_id=? AND month_start>=?";
