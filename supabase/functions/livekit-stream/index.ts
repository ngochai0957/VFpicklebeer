import {
    corsHeaders,
    jsonResponse,
    requireAdmin,
    ResponseError,
    startRoomCompositeEgress,
    stopLiveKitEgress
} from '../_shared/livekit.ts';

async function logEvent(adminClient: ReturnType<typeof import('https://esm.sh/@supabase/supabase-js@2').createClient>, streamId: string, eventType: string, payload: Record<string, unknown> = {}) {
    await adminClient.from('stream_events').insert({
        id: `evt_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`,
        stream_id: streamId,
        event_type: eventType,
        payload
    });
}

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const { user, adminClient } = await requireAdmin(req);
        const body = await req.json().catch(() => ({}));
        const action = String(body.action || '').trim();

        if (action === 'create') {
            const tournamentId = String(body.tournamentId || 'main').trim();
            const courtId = String(body.courtId || '').trim();
            const teamMatchId = String(body.teamMatchId || '').trim();
            const subMatchId = body.subMatchId ? String(body.subMatchId).trim() : null;
            const publisherId = String(body.publisherId || `DEVICE-${courtId || '01'}`).trim();

            if (!courtId || !teamMatchId) {
                return jsonResponse({ error: 'courtId and teamMatchId are required' }, 400);
            }

            // Idempotent: return existing active stream on this court if it matches the same match
            const { data: activeOnCourt } = await adminClient
                .from('match_streams')
                .select('*')
                .eq('court_id', courtId)
                .in('status', ['created', 'connecting', 'live', 'interrupted', 'ending'])
                .maybeSingle();

            if (activeOnCourt) {
                if (activeOnCourt.team_match_id === teamMatchId && (activeOnCourt.sub_match_id || null) === subMatchId) {
                    return jsonResponse({ stream: activeOnCourt, reused: true });
                }
                return jsonResponse(
                    { error: `Court ${courtId} đang có phiên live khác đang hoạt động (${activeOnCourt.room_name}). Hãy kết thúc phiên cũ trước.` },
                    409
                );
            }

            const streamId = `str_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`;
            const roomName = `court-${courtId}-${teamMatchId}${subMatchId ? `-${subMatchId}` : ''}-${Date.now().toString(36)}`
                .toLowerCase()
                .replace(/[^a-z0-9-_]/g, '-');

            const { data: created, error: insErr } = await adminClient
                .from('match_streams')
                .insert({
                    id: streamId,
                    tournament_id: tournamentId,
                    court_id: courtId,
                    team_match_id: teamMatchId,
                    sub_match_id: subMatchId,
                    provider: 'livekit',
                    room_name: roomName,
                    publisher_id: publisherId,
                    status: 'created',
                    is_public: true,
                    created_by: user.id
                })
                .select('*')
                .single();

            if (insErr) {
                return jsonResponse({ error: insErr.message }, 400);
            }

            await logEvent(adminClient, streamId, 'stream_created', { courtId, teamMatchId, subMatchId, publisherId });
            return jsonResponse({ stream: created, reused: false });
        }

        if (action === 'start') {
            const streamId = String(body.streamId || '').trim();
            if (!streamId) return jsonResponse({ error: 'streamId is required' }, 400);

            const { data: stream, error: sErr } = await adminClient
                .from('match_streams')
                .select('*')
                .eq('id', streamId)
                .maybeSingle();

            if (sErr || !stream) return jsonResponse({ error: 'Stream not found' }, 404);

            // Idempotent if already live
            if (stream.status === 'live') {
                const { data: existingRec } = await adminClient
                    .from('match_recordings')
                    .select('*')
                    .eq('stream_id', streamId)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();
                return jsonResponse({ stream, recording: existingRec || null, idempotent: true });
            }

            const nowIso = new Date().toISOString();
            const { data: updatedStream, error: uErr } = await adminClient
                .from('match_streams')
                .update({
                    status: 'live',
                    started_at: stream.started_at || nowIso,
                    publisher_id: body.publisherId ? String(body.publisherId) : stream.publisher_id
                })
                .eq('id', streamId)
                .select('*')
                .single();

            if (uErr) return jsonResponse({ error: uErr.message }, 400);

            await logEvent(adminClient, streamId, 'stream_started', { room_name: stream.room_name });

            // Start LiveKit Egress recording
            const recId = `rec_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`;
            const filePath = `recordings/${stream.tournament_id}/court-${stream.court_id}/${stream.room_name}-${recId}.mp4`;

            let recStatus: 'recording' | 'failed' = 'recording';
            let egressId: string | null = null;
            let errorMessage: string | null = null;

            try {
                const egressRes = await startRoomCompositeEgress(stream.room_name, filePath);
                if (egressRes.configured) {
                    egressId = egressRes.egressId;
                } else {
                    recStatus = 'failed';
                    errorMessage = egressRes.reason;
                }
            } catch (egErr) {
                recStatus = 'failed';
                errorMessage = egErr instanceof Error ? egErr.message : 'Failed to start Egress';
            }

            const { data: recording } = await adminClient
                .from('match_recordings')
                .insert({
                    id: recId,
                    tournament_id: stream.tournament_id,
                    team_match_id: stream.team_match_id,
                    sub_match_id: stream.sub_match_id,
                    stream_id: streamId,
                    provider_recording_id: egressId,
                    status: recStatus,
                    file_path: filePath,
                    error_message: errorMessage,
                    started_at: nowIso
                })
                .select('*')
                .single();

            await logEvent(
                adminClient,
                streamId,
                recStatus === 'recording' ? 'recording_started' : 'recording_failed',
                { recId, egressId, errorMessage }
            );

            return jsonResponse({ stream: updatedStream, recording });
        }

        if (action === 'stop') {
            const streamId = String(body.streamId || '').trim();
            if (!streamId) return jsonResponse({ error: 'streamId is required' }, 400);

            const { data: stream, error: sErr } = await adminClient
                .from('match_streams')
                .select('*')
                .eq('id', streamId)
                .maybeSingle();

            if (sErr || !stream) return jsonResponse({ error: 'Stream not found' }, 404);
            if (stream.status === 'ended') {
                return jsonResponse({ stream, idempotent: true });
            }

            const nowIso = new Date().toISOString();
            const { data: endedStream } = await adminClient
                .from('match_streams')
                .update({ status: 'ended', ended_at: nowIso })
                .eq('id', streamId)
                .select('*')
                .single();

            // Stop active recording -> transition to 'processing' (NEVER 'ready' until webhook confirms!)
            const { data: activeRec } = await adminClient
                .from('match_recordings')
                .select('*')
                .eq('stream_id', streamId)
                .eq('status', 'recording')
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();

            let updatedRec = activeRec || null;
            if (activeRec) {
                if (activeRec.provider_recording_id) {
                    await stopLiveKitEgress(activeRec.provider_recording_id);
                }
                const { data: recRow } = await adminClient
                    .from('match_recordings')
                    .update({ status: 'processing', ended_at: nowIso })
                    .eq('id', activeRec.id)
                    .select('*')
                    .single();
                updatedRec = recRow;
            }

            await logEvent(adminClient, streamId, 'stream_ended', { recordingId: updatedRec?.id || null });
            return jsonResponse({ stream: endedStream, recording: updatedRec });
        }

        return jsonResponse({ error: `Unsupported action: ${action}` }, 400);
    } catch (err) {
        if (err instanceof ResponseError) {
            return jsonResponse({ error: err.message }, err.status);
        }
        return jsonResponse({ error: err instanceof Error ? err.message : 'Internal error' }, 500);
    }
});
