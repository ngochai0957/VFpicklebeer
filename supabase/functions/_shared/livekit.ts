import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

export const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

export function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            ...corsHeaders,
            'Content-Type': 'application/json'
        }
    });
}

export function getSupabaseAdmin() {
    const url = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!url || !serviceRoleKey) {
        throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
    }
    return createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false }
    });
}

export async function requireAdmin(req: Request) {
    const authHeader = req.headers.get('Authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!jwt) {
        throw new ResponseError(401, 'Missing Authorization bearer token');
    }

    const adminClient = getSupabaseAdmin();
    const { data: userData, error: userErr } = await adminClient.auth.getUser(jwt);
    if (userErr || !userData?.user) {
        throw new ResponseError(401, 'Invalid or expired auth token');
    }

    const { data: adminRow, error: adminErr } = await adminClient
        .from('admin_users')
        .select('user_id')
        .eq('user_id', userData.user.id)
        .maybeSingle();

    if (adminErr || !adminRow?.user_id) {
        throw new ResponseError(403, 'User is not registered in admin_users');
    }

    return { user: userData.user, adminClient };
}

export class ResponseError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

function base64UrlEncode(input: Uint8Array | string): string {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function signHs256Jwt(payload: Record<string, unknown>, secret: string): Promise<string> {
    const header = { alg: 'HS256', typ: 'JWT' };
    const encodedHeader = base64UrlEncode(JSON.stringify(header));
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${encodedHeader}.${encodedPayload}`;

    const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
    return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function createLiveKitToken(opts: {
    identity: string;
    name?: string;
    room: string;
    canPublish: boolean;
    canSubscribe: boolean;
    ttlSeconds?: number;
}) {
    const apiKey = (Deno.env.get('LIVEKIT_API_KEY') ?? '').trim();
    const apiSecret = (Deno.env.get('LIVEKIT_API_SECRET') ?? '').trim();
    if (!apiKey || !apiSecret) {
        throw new ResponseError(500, 'LiveKit credentials are not configured on server');
    }

    const now = Math.floor(Date.now() / 1000);
    const payload = {
        iss: apiKey,
        sub: opts.identity,
        name: opts.name || opts.identity,
        nbf: now - 10,
        exp: now + (opts.ttlSeconds ?? 6 * 3600),
        video: {
            roomJoin: true,
            room: opts.room,
            canPublish: opts.canPublish,
            canSubscribe: opts.canSubscribe,
            canPublishData: opts.canPublish
        }
    };

    return await signHs256Jwt(payload, apiSecret);
}

export function getLiveKitHttpUrl(): string {
    const raw = (Deno.env.get('LIVEKIT_URL') ?? '').trim();
    if (!raw) throw new ResponseError(500, 'LIVEKIT_URL is not configured');
    return raw.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://').replace(/\/$/, '');
}

async function createLiveKitServerToken(videoGrant: Record<string, unknown>) {
    const apiKey = (Deno.env.get('LIVEKIT_API_KEY') ?? '').trim();
    const apiSecret = (Deno.env.get('LIVEKIT_API_SECRET') ?? '').trim();
    if (!apiKey || !apiSecret) {
        throw new ResponseError(500, 'LiveKit credentials are not configured');
    }
    const now = Math.floor(Date.now() / 1000);
    return await signHs256Jwt(
        {
            iss: apiKey,
            nbf: now - 10,
            exp: now + 300,
            video: videoGrant
        },
        apiSecret
    );
}

export async function startRoomCompositeEgress(roomName: string, filePath: string) {
    const bucket = (Deno.env.get('R2_BUCKET') ?? '').trim();
    const endpoint = (Deno.env.get('R2_ENDPOINT') ?? '').trim();
    const accessKey = (Deno.env.get('R2_ACCESS_KEY') ?? '').trim();
    const secretKey = (Deno.env.get('R2_SECRET_KEY') ?? '').trim();

    if (!bucket || !endpoint || !accessKey || !secretKey) {
        return { configured: false as const, reason: 'R2/S3 storage env vars not configured' };
    }

    const httpUrl = getLiveKitHttpUrl();
    const token = await createLiveKitServerToken({ roomRecord: true, room: roomName });

    const res = await fetch(`${httpUrl}/twirp/livekit.Egress/StartRoomCompositeEgress`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            room_name: roomName,
            layout: 'single-speaker',
            file_outputs: [
                {
                    file_type: 'MP4',
                    filepath: filePath,
                    s3: {
                        access_key: accessKey,
                        secret: secretKey,
                        region: Deno.env.get('R2_REGION') || 'auto',
                        endpoint,
                        bucket,
                        force_path_style: true
                    }
                }
            ]
        })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data?.msg || data?.message || `LiveKit Egress start failed (${res.status})`);
    }
    return {
        configured: true as const,
        egressId: String(data?.egress_id || data?.egressId || '')
    };
}

export async function stopLiveKitEgress(egressId: string) {
    if (!egressId) return null;
    const httpUrl = getLiveKitHttpUrl();
    const token = await createLiveKitServerToken({ roomRecord: true });

    const res = await fetch(`${httpUrl}/twirp/livekit.Egress/StopEgress`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ egress_id: egressId })
    });

    if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn('StopEgress warning:', res.status, text);
        return null;
    }
    return await res.json().catch(() => ({}));
}

export async function verifyLiveKitWebhook(req: Request, rawBody: string): Promise<boolean> {
    const apiSecret = (Deno.env.get('LIVEKIT_API_SECRET') ?? '').trim();
    if (!apiSecret) return false;

    const authHeader = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    const parts = authHeader.split('.');
    if (parts.length !== 3) return false;

    const [hB64, pB64, sB64] = parts;
    const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(apiSecret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['verify']
    );

    const sigBytes = Uint8Array.from(atob(sB64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const validSig = await crypto.subtle.verify(
        'HMAC',
        key,
        sigBytes,
        new TextEncoder().encode(`${hB64}.${pB64}`)
    );
    if (!validSig) return false;

    const payloadJson = JSON.parse(atob(pB64.replace(/-/g, '+').replace(/_/g, '/')));
    if (payloadJson?.sha256) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawBody));
        const b64Digest = btoa(String.fromCharCode(...new Uint8Array(digest)));
        if (b64Digest !== payloadJson.sha256 && payloadJson.sha256 !== base64UrlEncode(new Uint8Array(digest))) {
            return false;
        }
    }
    return true;
}
