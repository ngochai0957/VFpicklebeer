-- ============================================================================
-- VACIF PickleBeer — Mobile Live Streaming & Match Recording Migration
-- ============================================================================
-- Run this script in Supabase Dashboard -> SQL Editor AFTER supabase/schema.sql.
-- Safe to re-run (idempotent).
-- ============================================================================

-- 1. Courts (extensible: 01, 02, 03, ...)
CREATE TABLE IF NOT EXISTS public.courts (
    id TEXT PRIMARY KEY,
    tournament_id TEXT NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
    court_number TEXT NOT NULL,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 1,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tournament_id, court_number)
);

CREATE INDEX IF NOT EXISTS idx_courts_tournament ON public.courts(tournament_id, sort_order);

-- Seed default 2 courts for 'main' tournament if tournament exists
INSERT INTO public.courts (id, tournament_id, court_number, name, sort_order, is_active)
SELECT '01', id, '01', 'Court 01', 1, true FROM public.tournaments WHERE id = 'main'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.courts (id, tournament_id, court_number, name, sort_order, is_active)
SELECT '02', id, '02', 'Court 02', 2, true FROM public.tournaments WHERE id = 'main'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.courts (id, tournament_id, court_number, name, sort_order, is_active)
SELECT '03', id, '03', 'Court 03', 3, true FROM public.tournaments WHERE id = 'main'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.courts (id, tournament_id, court_number, name, sort_order, is_active)
SELECT '04', id, '04', 'Court 04', 4, true FROM public.tournaments WHERE id = 'main'
ON CONFLICT (id) DO NOTHING;

-- 2. MatchStreams (one isolated LiveKit room per live session)
CREATE TABLE IF NOT EXISTS public.match_streams (
    id TEXT PRIMARY KEY,
    tournament_id TEXT NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
    court_id TEXT NOT NULL REFERENCES public.courts(id) ON DELETE RESTRICT,
    team_match_id TEXT NOT NULL REFERENCES public.team_matches(id) ON DELETE CASCADE,
    sub_match_id TEXT REFERENCES public.sub_matches(id) ON DELETE SET NULL,
    provider TEXT NOT NULL DEFAULT 'livekit',
    room_name TEXT NOT NULL UNIQUE,
    room_sid TEXT,
    publisher_id TEXT,
    status TEXT NOT NULL DEFAULT 'created' CHECK (
        status IN ('created', 'connecting', 'live', 'interrupted', 'ending', 'ended', 'failed')
    ),
    is_public BOOLEAN NOT NULL DEFAULT true,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    started_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_match_streams_tournament ON public.match_streams(tournament_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_match_streams_court_status ON public.match_streams(court_id, status);
CREATE INDEX IF NOT EXISTS idx_match_streams_match ON public.match_streams(team_match_id, sub_match_id);

-- Enforce at most ONE active live stream per court at any time
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_stream_per_court
    ON public.match_streams(court_id)
    WHERE status IN ('created', 'connecting', 'live', 'interrupted', 'ending');

-- Enforce at most ONE active live stream per match at any time
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_stream_per_match
    ON public.match_streams(team_match_id, COALESCE(sub_match_id, ''))
    WHERE status IN ('created', 'connecting', 'live', 'interrupted', 'ending');

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION public.touch_match_streams_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_match_streams_updated_at ON public.match_streams;
CREATE TRIGGER trg_match_streams_updated_at
    BEFORE UPDATE ON public.match_streams
    FOR EACH ROW
    EXECUTE FUNCTION public.touch_match_streams_updated_at();

-- 3. MatchRecordings (linked to match_streams, team_matches, and sub_matches)
CREATE TABLE IF NOT EXISTS public.match_recordings (
    id TEXT PRIMARY KEY,
    tournament_id TEXT NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
    team_match_id TEXT NOT NULL REFERENCES public.team_matches(id) ON DELETE CASCADE,
    sub_match_id TEXT REFERENCES public.sub_matches(id) ON DELETE SET NULL,
    stream_id TEXT NOT NULL REFERENCES public.match_streams(id) ON DELETE CASCADE,
    provider_recording_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'recording', 'processing', 'ready', 'failed', 'deleted')
    ),
    file_path TEXT,
    playback_url TEXT,
    thumbnail_url TEXT,
    duration_seconds INTEGER,
    file_size BIGINT,
    error_message TEXT,
    started_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    ready_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_match_recordings_match ON public.match_recordings(team_match_id, sub_match_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_match_recordings_stream ON public.match_recordings(stream_id);
CREATE INDEX IF NOT EXISTS idx_match_recordings_provider ON public.match_recordings(provider_recording_id);

-- 4. StreamEvents (operational audit trail)
CREATE TABLE IF NOT EXISTS public.stream_events (
    id TEXT PRIMARY KEY,
    stream_id TEXT NOT NULL REFERENCES public.match_streams(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stream_events_stream ON public.stream_events(stream_id, created_at DESC);

-- 5. Row Level Security
ALTER TABLE public.courts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_streams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_recordings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stream_events ENABLE ROW LEVEL SECURITY;

-- Courts: public read, admin write
DROP POLICY IF EXISTS "Public read courts" ON public.courts;
CREATE POLICY "Public read courts"
    ON public.courts FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "Admin write courts" ON public.courts;
CREATE POLICY "Admin write courts"
    ON public.courts FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- MatchStreams: public read if is_public=true (or admin), admin write
DROP POLICY IF EXISTS "Public read public streams" ON public.match_streams;
CREATE POLICY "Public read public streams"
    ON public.match_streams FOR SELECT TO anon, authenticated
    USING (is_public = true OR public.is_admin());
DROP POLICY IF EXISTS "Admin write streams" ON public.match_streams;
CREATE POLICY "Admin write streams"
    ON public.match_streams FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- MatchRecordings: public read only when ready (or admin), admin write
DROP POLICY IF EXISTS "Public read ready recordings" ON public.match_recordings;
CREATE POLICY "Public read ready recordings"
    ON public.match_recordings FOR SELECT TO anon, authenticated
    USING (status = 'ready' OR public.is_admin());
DROP POLICY IF EXISTS "Admin write recordings" ON public.match_recordings;
CREATE POLICY "Admin write recordings"
    ON public.match_recordings FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- StreamEvents: admin only
DROP POLICY IF EXISTS "Admin read stream events" ON public.stream_events;
CREATE POLICY "Admin read stream events"
    ON public.stream_events FOR SELECT TO authenticated USING (public.is_admin());
DROP POLICY IF EXISTS "Admin insert stream events" ON public.stream_events;
CREATE POLICY "Admin insert stream events"
    ON public.stream_events FOR INSERT TO authenticated WITH CHECK (public.is_admin());

-- 6. Realtime Replication
ALTER TABLE public.courts REPLICA IDENTITY FULL;
ALTER TABLE public.match_streams REPLICA IDENTITY FULL;
ALTER TABLE public.match_recordings REPLICA IDENTITY FULL;

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['courts', 'match_streams', 'match_recordings']
    LOOP
        IF NOT EXISTS (
            SELECT 1
            FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = tbl
        ) THEN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
        END IF;
    END LOOP;
END $$;
