BEGIN;
SET LOCAL lock_timeout = '5s';

-- The search run owns all chunks. Its encrypted manifest is published only on
-- completion, so an unfinished run cannot be mistaken for a complete archive.
CREATE TABLE IF NOT EXISTS public.workspace_search_result_chunks (
  search_run_id uuid NOT NULL REFERENCES public.workspace_search_runs(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK (stage IN ('internal', 'colleagues', 'master', 'staff', 'profiles', 'staffProfiles')),
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  encrypted_result text NOT NULL,
  PRIMARY KEY (search_run_id, stage, chunk_index)
);

-- A run can outlive its archive when an approval still references the proof.
CREATE OR REPLACE FUNCTION public.clear_workspace_search_result_chunks() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.workspace_search_result_chunks WHERE search_run_id = NEW.id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS clear_workspace_search_result_chunks ON public.workspace_search_runs;
CREATE TRIGGER clear_workspace_search_result_chunks
  AFTER UPDATE OF state, encrypted_result ON public.workspace_search_runs
  FOR EACH ROW WHEN (NEW.state IN ('failed', 'cancelled')
    OR (OLD.encrypted_result IS NOT NULL AND NEW.encrypted_result IS NULL))
  EXECUTE FUNCTION public.clear_workspace_search_result_chunks();

COMMIT;
