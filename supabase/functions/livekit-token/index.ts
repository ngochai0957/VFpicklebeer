import {
    corsHeaders,
    createLiveKitToken,
    getSupabaseAdmin,
    jsonResponse,
    requireAdmin,
    ResponseError
} from '../_shared/livekit.ts';

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const body = await req.json().catch(() => ({}));
        const streamId = String(body.streamId || '').trim();
        const role = body.role === 'publisher' ? 'publisher' : 'viewer';
        const deviceId = String(body.deviceId || '').trim();

        if (!streamId) {
            return jsonResponse({ error: 'streamId is required' }, 400);
        }

        const adminClient = getSupabaseAdmin();
        const { data: stream, error } = await adminClient
            .from('match_streams')
            .select('*')
            .eq('id', streamId)
            .maybeSingle();

        if (error || !stream) {
            return jsonResponse({ error: 'Stream not found' }, 404);
        }

        if (role === 'publisher') {
            const { user } = await requireAdmin(req);
            const identity = deviceId || `publisher-${user.id.slice(0, 8)}`;
            const token = await createLiveKitToken({
                identity,
                name: `Court ${stream.court_id} Camera`,
                room: stream.room_name,
                canPublish: true,
                canSubscribe: false
            });
            return jsonResponse({
                url: (Deno.env.get('LIVEKIT_URL') ?? '').trim(),
                token,
                roomName: stream.room_name,
                identity
            });
        }

        // Viewer role: allow public when stream.is_public is true, otherwise require Admin
        if (!stream.is_public) {
            await requireAdmin(req);
        }

        const viewerIdentity = deviceId || `tv-court-${stream.court_id}-${crypto.randomUUID().slice(0, 6)}`;
        const token = await createLiveKitToken({
            identity: viewerIdentity,
            name: `TV Court ${stream.court_id}`,
            room: stream.room_name,
            canPublish: false,
            canSubscribe: true
        });

        return jsonResponse({
            url: (Deno.env.get('LIVEKIT_URL') ?? '').trim(),
            token,
            roomName: stream.room_name,
            identity: viewerIdentity
        });
    } catch (err) {
        if (err instanceof ResponseError) {
            return jsonResponse({ error: err.message }, err.status);
        }
        return jsonResponse({ error: err instanceof Error ? err.message : 'Internal error' }, 500);
    }
});
