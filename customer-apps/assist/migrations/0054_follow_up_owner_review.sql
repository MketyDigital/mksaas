ALTER TABLE follow_up_candidates
  ADD COLUMN owner_review_only INTEGER NOT NULL DEFAULT 0 CHECK (owner_review_only IN (0,1));
