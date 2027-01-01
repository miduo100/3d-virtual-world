-- Per-installation capability grants. No bearer secrets or business data in the audit trail.
CREATE TABLE IF NOT EXISTS mcp_admin_settings (
  site text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS mcp_admin_tokens (
  id uuid PRIMARY KEY, site text NOT NULL REFERENCES mcp_admin_settings(site),
  admin_id integer NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  name text NOT NULL, prefix text NOT NULL, token_hash text UNIQUE NOT NULL,
  scopes text[] NOT NULL, allow_write boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  last_seen_at timestamptz, revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS mcp_admin_tokens_owner ON mcp_admin_tokens (site, admin_id, created_at DESC);
-- Previously issued clients needed an independent browser approval. Never promote those grants.
ALTER TABLE mcp_admin_tokens
  ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS pair_until timestamptz,
  ADD COLUMN IF NOT EXISTS pair_binding text;
CREATE TABLE IF NOT EXISTS mcp_admin_approvals (
  id uuid PRIMARY KEY, token_id uuid NOT NULL REFERENCES mcp_admin_tokens(id) ON DELETE CASCADE,
  tool text NOT NULL, request_id text NOT NULL, args jsonb NOT NULL, preview jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending', result jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '10 minutes'), decided_at timestamptz,
  UNIQUE (token_id,request_id)
);
CREATE INDEX IF NOT EXISTS mcp_admin_queue ON mcp_admin_approvals (token_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS mcp_admin_log (
  id bigserial PRIMARY KEY, site text NOT NULL, admin_id integer NOT NULL,
  token_id uuid, action text NOT NULL, status text NOT NULL,
  approval_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_admin_log_owner ON mcp_admin_log (site,admin_id,id DESC);

-- Capture changes from the browser, federation service and MCP equally, without recording keys.
CREATE TABLE IF NOT EXISTS mcp_trust_events (
  id bigserial PRIMARY KEY, world_id text NOT NULL, previous_world_id text, world_name text,
  event_type text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_trust_events_recent ON mcp_trust_events (created_at DESC);
CREATE OR REPLACE FUNCTION record_mcp_trust_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind text; previous_id text;
BEGIN
  IF TG_TABLE_NAME = 'pending_trust_requests' THEN
    kind := CASE NEW.status WHEN 'pending' THEN 'requested' WHEN 'approved' THEN 'approved'
                         WHEN 'rejected' THEN 'rejected' END;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO mcp_trust_events (world_id,world_name,event_type) VALUES (OLD.world_id,OLD.world_name,'removed');
    RETURN OLD;
  ELSIF TG_OP = 'INSERT' THEN kind := 'added';
  ELSIF OLD.world_id IS DISTINCT FROM NEW.world_id THEN
    kind := 'rebound';
    previous_id := OLD.world_id;
  ELSIF OLD.enabled IS DISTINCT FROM NEW.enabled THEN
    kind := CASE WHEN NEW.enabled THEN 'enabled' ELSE 'disabled' END;
  END IF;
  IF kind IS NOT NULL THEN
    INSERT INTO mcp_trust_events(world_id,previous_world_id,world_name,event_type)
      VALUES (NEW.world_id,previous_id,NEW.world_name,kind);
  END IF;
  RETURN NEW;
END $$;
DO $$
BEGIN
  IF to_regclass('trusted_worlds') IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM pg_trigger WHERE tgname='mcp_trust_changes' AND tgrelid=to_regclass('trusted_worlds')) THEN
    CREATE TRIGGER mcp_trust_changes AFTER INSERT OR UPDATE OR DELETE ON trusted_worlds
      FOR EACH ROW EXECUTE FUNCTION record_mcp_trust_event();
  END IF;
  IF to_regclass('pending_trust_requests') IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM pg_trigger WHERE tgname='mcp_trust_requests' AND tgrelid=to_regclass('pending_trust_requests')) THEN
    CREATE TRIGGER mcp_trust_requests AFTER INSERT OR UPDATE ON pending_trust_requests
      FOR EACH ROW EXECUTE FUNCTION record_mcp_trust_event();
  END IF;
END $$;
