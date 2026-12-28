/**
 * Mobile WebRTC Camera Publisher & TV Viewer powered by LiveKit Client SDK.
 * Dynamically imports livekit-client only when needed so offline/unit tests
 * and initial page load remain fast and dependency-free.
 */

const LIVEKIT_ESM_URL = 'https://cdn.jsdelivr.net/npm/livekit-client@2/dist/livekit-client.esm.mjs';

let livekitPromise = null;
async function loadLiveKit() {
    if (!livekitPromise) {
        livekitPromise = import(LIVEKIT_ESM_URL);
    }
    return livekitPromise;
}

export function getOrCreateDeviceId() {
    if (typeof localStorage === 'undefined') return 'DEVICE-WEB';
    const key = 'vacif_live_device_id_v1';
    let id = localStorage.getItem(key);
    if (!id) {
        id = `DEVICE-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
        localStorage.setItem(key, id);
    }
    return id;
}

export class LivePublisherController {
    constructor({ onStateChange } = {}) {
        this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};
        this.mediaStream = null;
        this.room = null;
        this.facingMode = 'environment';
        this.micEnabled = true;
        this.wakeLock = null;
        this.connectionState = 'idle'; // idle | preview | connecting | live | reconnecting | error
        this.videoEl = null;
    }

    _emit(extra = {}) {
        this.onStateChange({
            connectionState: this.connectionState,
            facingMode: this.facingMode,
            micEnabled: this.micEnabled,
            hasPreview: Boolean(this.mediaStream),
            ...extra
        });
    }

    async requestWakeLock() {
        try {
            if (typeof navigator !== 'undefined' && 'wakeLock' in navigator && !this.wakeLock) {
                this.wakeLock = await navigator.wakeLock.request('screen');
                this.wakeLock.addEventListener('release', () => {
                    this.wakeLock = null;
                });
            }
        } catch {
            // WakeLock may be unavailable or denied; non-fatal
        }
    }

    async releaseWakeLock() {
        try {
            if (this.wakeLock) {
                await this.wakeLock.release();
                this.wakeLock = null;
            }
        } catch {
            this.wakeLock = null;
        }
    }

    async startPreview(videoEl, opts = {}) {
        if (!navigator?.mediaDevices?.getUserMedia) {
            throw new Error('Trình duyệt không hỗ trợ Camera (yêu cầu HTTPS và Chrome/Safari mới).');
        }
        if (opts.facingMode) this.facingMode = opts.facingMode;
        this.videoEl = videoEl || this.videoEl;

        // Stop previous tracks first (required on iOS Safari before switching cameras)
        this._stopMediaTracks();

        const primaryConstraints = {
            video: {
                facingMode: { ideal: this.facingMode },
                width: { ideal: opts.width || 1280 },
                height: { ideal: opts.height || 720 },
                frameRate: { ideal: opts.frameRate || 30 }
            },
            audio: {
                echoCancellation: true,
                noiseSuppression: true
            }
        };

        try {
            this.mediaStream = await navigator.mediaDevices.getUserMedia(primaryConstraints);
        } catch {
            try {
                this.mediaStream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: { ideal: this.facingMode } },
                    audio: true
                });
            } catch {
                this.mediaStream = await navigator.mediaDevices.getUserMedia({
                    video: true,
                    audio: true
                });
            }
        }
        for (const t of this.mediaStream.getAudioTracks()) {
            t.enabled = this.micEnabled;
        }

        if (this.videoEl) {
            this.videoEl.muted = true;
            this.videoEl.playsInline = true;
            this.videoEl.autoplay = true;
            this.videoEl.srcObject = this.mediaStream;
            this.videoEl.onloadedmetadata = () => {
                this.videoEl?.play?.().catch(() => {});
            };
            await this.videoEl.play().catch(() => {});
        }

        if (this.connectionState === 'idle') {
            this.connectionState = 'preview';
        }
        this._emit();
        return this.mediaStream;
    }

    async switchCamera(videoEl) {
        const nextFacing = this.facingMode === 'environment' ? 'user' : 'environment';
        const prevRoom = this.room;
        const wasLive = this.connectionState === 'live' && prevRoom;

        await this.startPreview(videoEl || this.videoEl, { facingMode: nextFacing });

        if (wasLive && this.mediaStream) {
            const { Track } = await loadLiveKit();
            const newVideoTrack = this.mediaStream.getVideoTracks()[0];
            if (newVideoTrack) {
                const pub = prevRoom.localParticipant.getTrackPublication(Track.Source.Camera);
                if (pub?.track) {
                    await prevRoom.localParticipant.unpublishTrack(pub.track, false);
                }
                await prevRoom.localParticipant.publishTrack(newVideoTrack, {
                    name: 'camera',
                    source: Track.Source.Camera,
                    simulcast: true
                });
            }
        }
        this._emit();
    }

    async toggleMic() {
        this.micEnabled = !this.micEnabled;
        if (this.mediaStream) {
            for (const t of this.mediaStream.getAudioTracks()) {
                t.enabled = this.micEnabled;
            }
        }
        if (this.room?.localParticipant) {
            await this.room.localParticipant.setMicrophoneEnabled(this.micEnabled).catch(() => {});
        }
        this._emit();
        return this.micEnabled;
    }

    async connectAndPublish({ url, token }) {
        if (!url || !token) {
            throw new Error('Thiếu LiveKit URL hoặc Publisher Token.');
        }
        if (!this.mediaStream) {
            await this.startPreview(this.videoEl);
        }

        this.connectionState = 'connecting';
        this._emit();

        const { Room, RoomEvent, Track } = await loadLiveKit();
        const room = new Room({
            adaptiveStream: true,
            dynacast: true
        });

        room.on(RoomEvent.Reconnecting, () => {
            this.connectionState = 'reconnecting';
            this._emit();
        });
        room.on(RoomEvent.Reconnected, () => {
            this.connectionState = 'live';
            this._emit();
        });
        room.on(RoomEvent.Disconnected, () => {
            if (this.connectionState !== 'idle') {
                this.connectionState = 'preview';
                this._emit();
            }
        });

        await room.connect(url, token);
        this.room = room;

        const videoTrack = this.mediaStream.getVideoTracks()[0];
        const audioTrack = this.mediaStream.getAudioTracks()[0];

        if (videoTrack) {
            await room.localParticipant.publishTrack(videoTrack, {
                name: 'camera',
                source: Track.Source.Camera,
                simulcast: true
            });
        }
        if (audioTrack) {
            await room.localParticipant.publishTrack(audioTrack, {
                name: 'microphone',
                source: Track.Source.Microphone
            });
        }

        await this.requestWakeLock();
        this.connectionState = 'live';
        this._emit();
        return room;
    }

    _stopMediaTracks() {
        if (this.mediaStream) {
            for (const track of this.mediaStream.getTracks()) {
                try { track.stop(); } catch {}
            }
            this.mediaStream = null;
        }
    }

    async disconnect({ stopCamera = false } = {}) {
        if (this.room) {
            try { await this.room.disconnect(); } catch {}
            this.room = null;
        }
        await this.releaseWakeLock();
        if (stopCamera) {
            this._stopMediaTracks();
            if (this.videoEl) {
                this.videoEl.srcObject = null;
            }
            this.connectionState = 'idle';
        } else {
            this.connectionState = this.mediaStream ? 'preview' : 'idle';
        }
        this._emit();
    }
}

export class LiveTvViewerController {
    constructor({ onStateChange } = {}) {
        this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};
        this.room = null;
        this.currentStreamId = null;
        this.state = 'idle'; // idle | connecting | live | reconnecting | waiting | error
        this.videoEl = null;
        this.audioEls = [];
    }

    _emit(extra = {}) {
        this.onStateChange({
            state: this.state,
            streamId: this.currentStreamId,
            ...extra
        });
    }

    async connectAndWatch({ streamId, url, token, videoEl }) {
        if (this.currentStreamId === streamId && this.room && (this.state === 'live' || this.state === 'connecting')) {
            return;
        }
        await this.disconnect();

        this.currentStreamId = streamId;
        this.videoEl = videoEl;
        this.state = 'connecting';
        this._emit();

        const { Room, RoomEvent, Track } = await loadLiveKit();
        const room = new Room({
            adaptiveStream: true,
            dynacast: true
        });
        this.room = room;

        const attachTrack = (track) => {
            if (track.kind === Track.Kind.Video) {
                if (!this.videoEl) return;
                this.videoEl.muted = true;
                this.videoEl.playsInline = true;
                this.videoEl.autoplay = true;
                track.attach(this.videoEl);
                this.videoEl.play?.().catch(() => {});
                this.state = 'live';
                this._emit();
            } else if (track.kind === Track.Kind.Audio) {
                const audioEl = track.attach();
                audioEl.muted = this.videoEl ? this.videoEl.muted : true;
                audioEl.autoplay = true;
                audioEl.style.display = 'none';
                document.body.appendChild(audioEl);
                audioEl.play?.().catch(() => {});
                this.audioEls.push(audioEl);
            }
        };

        room.on(RoomEvent.TrackSubscribed, (track) => attachTrack(track));
        room.on(RoomEvent.TrackUnsubscribed, (track) => {
            try { track.detach(); } catch {}
            if (track.kind === Track.Kind.Video) {
                this.state = 'waiting';
                this._emit();
            }
        });
        room.on(RoomEvent.Reconnecting, () => {
            this.state = 'reconnecting';
            this._emit();
        });
        room.on(RoomEvent.Reconnected, () => {
            this.state = this.videoEl?.srcObject ? 'live' : 'waiting';
            this._emit();
        });
        room.on(RoomEvent.Disconnected, () => {
            if (this.currentStreamId === streamId) {
                this.state = 'waiting';
                this._emit();
            }
        });

        await room.connect(url, token);

        // Attach any already-published tracks
        let hasVideo = false;
        for (const participant of room.remoteParticipants.values()) {
            for (const pub of participant.trackPublications.values()) {
                if (pub.isSubscribed && pub.track) {
                    if (pub.track.kind === Track.Kind.Video) hasVideo = true;
                    attachTrack(pub.track);
                }
            }
        }
        if (!hasVideo && this.state === 'connecting') {
            this.state = 'waiting';
            this._emit();
        }
    }

    setMuted(muted) {
        if (this.videoEl) {
            this.videoEl.muted = muted;
            if (!muted) this.videoEl.play?.().catch(() => {});
        }
        for (const a of this.audioEls) {
            a.muted = muted;
            if (!muted) a.play?.().catch(() => {});
        }
    }

    async disconnect() {
        this.currentStreamId = null;
        for (const a of this.audioEls) {
            try { a.remove(); } catch {}
        }
        this.audioEls = [];
        if (this.room) {
            try { await this.room.disconnect(); } catch {}
            this.room = null;
        }
        this.state = 'idle';
        this._emit();
    }
}
