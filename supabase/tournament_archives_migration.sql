-- ============================================================================
-- VACIF PickleBeer — Tournament History / Archives Migration
-- ============================================================================
-- Run this script once in Supabase Dashboard -> SQL Editor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tournament_archives (
    id TEXT PRIMARY KEY,
    tournament_id TEXT NOT NULL DEFAULT 'main',
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    champion_name TEXT NOT NULL DEFAULT '',
    teams_count INTEGER NOT NULL DEFAULT 0,
    matches_count INTEGER NOT NULL DEFAULT 0,
    snapshot JSONB NOT NULL,
    archived_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tournament_archives_tid
    ON public.tournament_archives(tournament_id, archived_at DESC);

ALTER TABLE public.tournament_archives ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read tournament archives" ON public.tournament_archives;
CREATE POLICY "Public read tournament archives"
    ON public.tournament_archives
    FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS "Admin write tournament archives" ON public.tournament_archives;
CREATE POLICY "Admin write tournament archives"
    ON public.tournament_archives
    FOR ALL
    TO authenticated
    USING (public.is_admin())
    WITH CHECK (public.is_admin());
