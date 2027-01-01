-- No changes to source text, account tables or any NPC data.
CREATE TABLE IF NOT EXISTS language_preferences (
  account_kind text NOT NULL CHECK (account_kind IN ('admin','player')),
  account_id text NOT NULL,
  language varchar(5) NOT NULL CHECK (language IN ('zh-CN','en-US')),
  PRIMARY KEY(account_kind,account_id)
);

CREATE TABLE IF NOT EXISTS translation_daily_usage (
  day date PRIMARY KEY,
  requests integer NOT NULL DEFAULT 0
);

-- Only administrator-published, public display strings belong here.
CREATE TABLE IF NOT EXISTS display_translations (
  kind varchar(24) NOT NULL,
  original text NOT NULL,
  source_locale varchar(5) NOT NULL CHECK (source_locale IN ('zh-CN','en-US')),
  translation text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(kind,original)
);
