ALTER TABLE creative_jobs DROP CONSTRAINT IF EXISTS creative_jobs_mode_check;
ALTER TABLE creative_jobs ADD CONSTRAINT creative_jobs_mode_check CHECK (mode IN ('GENERATE', 'EDIT', 'VIDEO'));

CREATE INDEX IF NOT EXISTS creative_jobs_owner_mode_created_idx
  ON creative_jobs(owner_id, mode, created_at DESC, id DESC) WHERE deleted_at IS NULL;
