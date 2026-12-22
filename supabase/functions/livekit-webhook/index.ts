import { getSupabaseAdmin, jsonResponse, verifyLiveKitWebhook } from '../_shared/livekit.ts';

Deno.serve(async (req) => {
    const rawBody = await req.text();
    const isValid = await verifyLiveKitWebhook(req, rawBody);
    if (!isValid) {
        return jsonResponse({ error: 'Invalid LiveKit webhook signature' }, 401);
    }

    const event = JSON.parse(rawBody || '{}');
    const eventType = String(event.event || '');
    const adminClient = getSupabaseAdmin();

    const roomName = String(event.room?.name || event.egressInfo?.roomName || '').trim();
    let streamId: string | null = null;
    if (roomName) {
        const { data: stream } = await adminClient
            .from('match_streams')
            .select('id')
            .eq('room_name', roomName)
            .maybeSingle();
        streamId = stream?.id || null;
    }

    if (eventType === 'participant_joined' && streamId) {
        await adminClient.from('stream_events').insert({
            id: `evt_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`,
            stream_id: streamId,
            event_type: 'publisher_joined',
            payload: { identity: event.participant?.identity || '' }
        });
    } else if (eventType === 'participant_left' && streamId) {
        await adminClient.from('stream_events').insert({
            id: `evt_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`,
            stream_id: streamId,
            event_type: 'publisher_left',
            payload: { identity: event.participant?.identity || '' }
        });
    } else if (eventType === 'egress_ended') {
        const egressInfo = event.egressInfo || {};
        const egressId = String(egressInfo.egressId || egressInfo.egress_id || '').trim();
        const statusStr = String(egressInfo.status || '');
        const isComplete = statusStr === 'EGRESS_COMPLETE' || statusStr === '3';

        const fileResult = Array.isArray(egressInfo.fileResults) && egressInfo.fileResults.length > 0
            ? egressInfo.fileResults[0]
            : (egressInfo.file || {});

        const filePath = String(fileResult.filename || fileResult.location || '').trim();
        const publicBase = (Deno.env.get('R2_PUBLIC_BASE_URL') ?? '').replace(/\/$/, '');
        const playbackUrl = filePath
            ? (filePath.startsWith('http') ? filePath : (publicBase ? `${publicBase}/${filePath.replace(/^\//, '')}` : filePath))
            : null;

        const durationSec = fileResult.duration ? Math.round(Number(fileResult.duration) / 1e9) : null;
        const fileSize = fileResult.size ? Number(fileResult.size) : null;

        if (egressId) {
            const nowIso = new Date().toISOString();
            await adminClient
                .from('match_recordings')
                .update(
                    isComplete
                        ? {
                              status: 'ready',
                              file_path: filePath || undefined,
                              playback_url: playbackUrl,
                              duration_seconds: durationSec,
                              file_size: fileSize,
                              ready_at: nowIso
                          }
                        : {
                              status: 'failed',
                              error_message: String(egressInfo.error || statusStr || 'Egress failed'),
                              ended_at: nowIso
                          }
                )
                .eq('provider_recording_id', egressId);
        }

        if (streamId) {
            await adminClient.from('stream_events').insert({
                id: `evt_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`,
                stream_id: streamId,
                event_type: isComplete ? 'recording_finished' : 'recording_failed',
                payload: { egressId, status: statusStr, playbackUrl }
            });
        }
    }

    return jsonResponse({ ok: true });
});
