-- Optional PostgreSQL schema for durable multi-engineer reporting
-- Use this if you replace the "Completion Hook (Optional)" node in n8n
-- with a Postgres node (Execute Query / Insert).

CREATE TABLE IF NOT EXISTS training_completions (
  id                BIGSERIAL PRIMARY KEY,
  session_id        TEXT        NOT NULL,
  topic             TEXT        NOT NULL,
  assessed_level    TEXT        NOT NULL CHECK (assessed_level IN ('Beginner', 'Intermediate', 'Advanced')),
  diagnostic_score  SMALLINT    CHECK (diagnostic_score BETWEEN 0 AND 100),
  post_score        SMALLINT    NOT NULL CHECK (post_score BETWEEN 0 AND 100),
  score_delta       SMALLINT,
  passed            BOOLEAN     NOT NULL,
  attempts          INTEGER     NOT NULL DEFAULT 1,
  weak_areas        JSONB       NOT NULL DEFAULT '[]'::jsonb,
  completed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_training_completions_session
  ON training_completions (session_id);

CREATE INDEX IF NOT EXISTS idx_training_completions_topic_level
  ON training_completions (topic, assessed_level);

-- Example INSERT query for an n8n Postgres node (parameterized):
-- INSERT INTO training_completions (
--   session_id, topic, assessed_level, diagnostic_score, post_score,
--   score_delta, passed, attempts, weak_areas, completed_at
-- ) VALUES (
--   $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, COALESCE($10::timestamptz, NOW())
-- );
