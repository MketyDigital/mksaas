-- Separate maintenance scheduling from financial projection timestamps.
ALTER TABLE inference_attempt_index ADD COLUMN inspection_not_before INTEGER NOT NULL DEFAULT 0;
ALTER TABLE workload_inference_attempt_index ADD COLUMN inspection_not_before INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_assist_attempt_inspection_due
 ON inference_attempt_index(MAX(updated_at+60,inspection_not_before),attempt_id)
 WHERE status IN ('started','unknown_outcome','result_recorded');
CREATE INDEX IF NOT EXISTS idx_assist_workload_inspection_due
 ON workload_inference_attempt_index(MAX(updated_at+60,inspection_not_before),attempt_id)
 WHERE status IN ('started','unknown_outcome','result_recorded');
