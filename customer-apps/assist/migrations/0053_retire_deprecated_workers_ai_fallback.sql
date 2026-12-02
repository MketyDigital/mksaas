-- Cloudflare retired GLM-5.3 Flash on 2026-11-20. Keep it out of active
-- Assist routes so a failed primary never falls through to a dead model.
UPDATE model_route_targets
SET enabled=0,updated_at=unixepoch()
WHERE provider='workers-ai'
  AND provider_model='@cf/zai-org/glm-5.3-flash'
  AND enabled=1;

-- Keep compatibility summaries aligned with the next still-enabled ordered
-- target after retiring the fallback.
UPDATE model_routes
SET fallback_provider=(
      SELECT provider FROM model_route_targets
      WHERE scope_key=('global:' || model_routes.alias) AND position>0 AND enabled=1
      ORDER BY position LIMIT 1
    ),
    fallback_model=(
      SELECT provider_model FROM model_route_targets
      WHERE scope_key=('global:' || model_routes.alias) AND position>0 AND enabled=1
      ORDER BY position LIMIT 1
    ),
    fallback_provider_connection_id=(
      SELECT provider_connection_id FROM model_route_targets
      WHERE scope_key=('global:' || model_routes.alias) AND position>0 AND enabled=1
      ORDER BY position LIMIT 1
    ),
    updated_at=unixepoch()
WHERE fallback_provider='workers-ai'
  AND fallback_model='@cf/zai-org/glm-5.3-flash';

UPDATE customer_model_routes
SET fallback_provider=(
      SELECT provider FROM model_route_targets
      WHERE scope_key=('customer:' || customer_model_routes.customer_id || ':' || customer_model_routes.alias)
        AND position>0 AND enabled=1
      ORDER BY position LIMIT 1
    ),
    fallback_model=(
      SELECT provider_model FROM model_route_targets
      WHERE scope_key=('customer:' || customer_model_routes.customer_id || ':' || customer_model_routes.alias)
        AND position>0 AND enabled=1
      ORDER BY position LIMIT 1
    ),
    fallback_provider_connection_id=(
      SELECT provider_connection_id FROM model_route_targets
      WHERE scope_key=('customer:' || customer_model_routes.customer_id || ':' || customer_model_routes.alias)
        AND position>0 AND enabled=1
      ORDER BY position LIMIT 1
    ),
    updated_at=unixepoch()
WHERE fallback_provider='workers-ai'
  AND fallback_model='@cf/zai-org/glm-5.3-flash';
