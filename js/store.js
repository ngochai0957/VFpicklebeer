import { APP_CONFIG } from './config.js';
import { createInitialDemoState } from './demo-data.js';
import { normalizeConfig, sanitizeRegistrationPayload, snapshotSubMatchLineup } from './tournament-engine.js';

function isSubMatchStartedOrDone(sm) {
    if (!sm) return false;
    if (sm.status === 'live' || sm.status === 'completed') return true;
    return Array.isArray(sm.sets) && sm.sets.some((s) => (Number(s?.a) || 0) > 0 || (Number(s?.b) || 0) > 0);
}

function collectLineupSnapshotsForPlayedMatches(teamMatches = [], subMatches = [], prevTeamPairs = []) {
    const tmMap = new Map((teamMatches || []).map((tm) => [tm.id, tm]));
    const updated = [];
    for (const sm of subMatches || []) {
        if (!isSubMatchStartedOrDone(sm)) continue;
        if (sm?.format_override?.lineupLocked) continue;
        const tm = tmMap.get(sm.team_match_id) || null;
        const frozenOv = snapshotSubMatchLineup(sm, prevTeamPairs, tm);
        if (frozenOv) {
            updated.push({ ...sm, format_override: frozenOv });
        }
    }
    return updated;
}

const STORAGE_KEY_PREFIX = 'pickleball_team_league_v2_';
const SESSION_ADMIN_KEY = 'pickleball_team_league_local_admin_v1';
const BROADCAST_CHANNEL_NAME = 'pickleball_team_league_sync_v1';

function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

function defaultCourts(tournamentId) {
    const base = Array.isArray(APP_CONFIG.COURTS) && APP_CONFIG.COURTS.length > 0
        ? APP_CONFIG.COURTS
        : [
            { id: '01', court_number: '01', name: 'Court 01', sort_order: 1, is_active: true },
            { id: '02', court_number: '02', name: 'Court 02', sort_order: 2, is_active: true }
        ];
    return base.map((c, idx) => ({
        id: String(c.id || c.court_number || `0${idx + 1}`),
        tournament_id: tournamentId,
        court_number: String(c.court_number || c.id || `0${idx + 1}`),
        name: c.name || `Court 0${idx + 1}`,
        sort_order: Number(c.sort_order) || idx + 1,
        is_active: c.is_active !== false
    }));
}

function normalizeState(raw, tournamentId) {
    const fallback = createInitialDemoState(tournamentId);
    const tournament = raw?.tournament
        ? {
            ...fallback.tournament,
            ...raw.tournament,
            id: raw.tournament.id || tournamentId,
            config: normalizeConfig(raw.tournament.config)
        }
        : fallback.tournament;

    return {
        tournament,
        teams: Array.isArray(raw?.teams) ? raw.teams : [],
        teamPairs: Array.isArray(raw?.teamPairs) ? raw.teamPairs : [],
        teamMatches: Array.isArray(raw?.teamMatches) ? raw.teamMatches : [],
        subMatches: Array.isArray(raw?.subMatches) ? raw.subMatches : [],
        registrations: Array.isArray(raw?.registrations) ? raw.registrations : [],
        courts: Array.isArray(raw?.courts) && raw.courts.length > 0 ? raw.courts : defaultCourts(tournamentId),
        matchStreams: Array.isArray(raw?.matchStreams) ? raw.matchStreams : [],
        matchRecordings: Array.isArray(raw?.matchRecordings) ? raw.matchRecordings : [],
        archives: Array.isArray(raw?.archives) ? raw.archives : []
    };
}

/**
 * LocalStorage-backed store for immediate offline/demo testing.
 * Syncs across open browser tabs via BroadcastChannel + storage events.
 */
class LocalStore {
    constructor(tournamentId) {
        this.mode = 'local';
        this.tournamentId = tournamentId;
        this.storageKey = `${STORAGE_KEY_PREFIX}${tournamentId}`;
        this.listeners = new Set();
        this.authListeners = new Set();
        this.channel = typeof BroadcastChannel !== 'undefined'
            ? new BroadcastChannel(BROADCAST_CHANNEL_NAME)
            : null;
    }

    async init() {
        if (!localStorage.getItem(this.storageKey)) {
            const initial = createInitialDemoState(this.tournamentId);
            localStorage.setItem(this.storageKey, JSON.stringify(initial));
        }

        if (this.channel) {
            this.channel.onmessage = () => this._notifyData();
        }
        window.addEventListener('storage', (ev) => {
            if (ev.key === this.storageKey) this._notifyData();
            if (ev.key === SESSION_ADMIN_KEY) this._notifyAuth();
        });
    }

    _read() {
        try {
            const raw = localStorage.getItem(this.storageKey);
            if (!raw) return createInitialDemoState(this.tournamentId);
            const normalized = normalizeState(JSON.parse(raw), this.tournamentId);
            if (normalized.tournament.name === 'Giải Pickleball Team League 2026' || normalized.tournament.name === 'VACIF PickleBeer Team League 2026') {
                normalized.tournament.name = 'VaciF PickleBeer 2026 Team League';
                normalized.tournament.subtitle = 'Giải đồng đội VACIF • Đội hình cố định';
            }
            return normalized;
        } catch {
            return createInitialDemoState(this.tournamentId);
        }
    }

    _write(nextState) {
        const cloned = deepClone(nextState);
        cloned.tournament.updated_at = new Date().toISOString();
        localStorage.setItem(this.storageKey, JSON.stringify(cloned));
        if (this.channel) {
            this.channel.postMessage({ type: 'updated', at: Date.now() });
        }
        this._notifyData();
        return cloned;
    }

    _notifyData() {
        const state = this._read();
        for (const cb of this.listeners) cb(state);
    }

    _notifyAuth() {
        const status = this.isAdminSync();
        for (const cb of this.authListeners) cb(status);
    }

    isAdminSync() {
        return sessionStorage.getItem(SESSION_ADMIN_KEY) === 'true';
    }

    async getAuthState() {
        return {
            isAdmin: this.isAdminSync(),
            email: this.isAdminSync() ? 'local-admin' : null
        };
    }

    async signInAdmin({ password }) {
        if (!password || password !== APP_CONFIG.LOCAL_DEMO_PIN) {
            throw new Error('Sai mã PIN quản trị (Local Demo).');
        }
        sessionStorage.setItem(SESSION_ADMIN_KEY, 'true');
        this._notifyAuth();
        return { isAdmin: true, email: 'local-admin' };
    }

    async signOutAdmin() {
        sessionStorage.removeItem(SESSION_ADMIN_KEY);
        this._notifyAuth();
    }

    onAuthChange(cb) {
        this.authListeners.add(cb);
        return () => this.authListeners.delete(cb);
    }

    async fetchState() {
        return this._read();
    }

    subscribe(cb) {
        this.listeners.add(cb);
        return () => this.listeners.delete(cb);
    }

    async updateTournament(patch) {
        const state = this._read();
        state.tournament = {
            ...state.tournament,
            ...patch,
            config: normalizeConfig(patch.config ? { ...state.tournament.config, ...patch.config } : state.tournament.config)
        };
        return this._write(state);
    }

    async saveTeamAndPairs(team, pairs) {
        const state = this._read();
        const tIdx = state.teams.findIndex((t) => t.id === team.id);
        if (tIdx >= 0) state.teams[tIdx] = { ...state.teams[tIdx], ...team };
        else state.teams.push(team);

        for (const p of pairs) {
            const pIdx = state.teamPairs.findIndex((x) => x.id === p.id);
            if (pIdx >= 0) state.teamPairs[pIdx] = { ...state.teamPairs[pIdx], ...p };
            else state.teamPairs.push(p);
        }
        return this._write(state);
    }

    async saveAllRoster(nextTeams, nextPairs, removedTeamIds = [], removedPairIds = []) {
        const state = this._read();
        const removedTeamsSet = new Set(removedTeamIds);
        const removedPairsSet = new Set(removedPairIds);

        // Preserve exact player lineup on already live/completed/scored matches BEFORE overwriting teamPairs
        const frozenSubs = collectLineupSnapshotsForPlayedMatches(state.teamMatches, state.subMatches, state.teamPairs);
        if (frozenSubs.length > 0) {
            const frozenById = new Map(frozenSubs.map((s) => [s.id, s.format_override]));
            state.subMatches = state.subMatches.map((sm) => (
                frozenById.has(sm.id) ? { ...sm, format_override: frozenById.get(sm.id) } : sm
            ));
        }

        state.teams = deepClone(nextTeams);
        state.teamPairs = deepClone(nextPairs);

        if (removedTeamsSet.size > 0) {
            const removedMatchIds = new Set(
                state.teamMatches
                    .filter((tm) => removedTeamsSet.has(tm.team_a_id) || removedTeamsSet.has(tm.team_b_id))
                    .map((tm) => tm.id)
            );
            state.teamMatches = state.teamMatches.filter((tm) => !removedMatchIds.has(tm.id));
            state.subMatches = state.subMatches.filter((sm) => !removedMatchIds.has(sm.team_match_id));
        }

        // Sync sub-matches when levelsCount expands or shrinks
        const levelsCount = Math.max(1, Number(state.tournament.config?.levelsCount) || 3);
        const pairLookup = new Map(state.teamPairs.map((p) => [`${p.team_id}:${p.level_index}`, p.id]));

        state.subMatches = state.subMatches.filter((sm) => {
            if (sm.level_index > levelsCount) return false;
            if (removedPairsSet.has(sm.pair_a_id) || removedPairsSet.has(sm.pair_b_id)) {
                return sm.level_index <= levelsCount;
            }
            return true;
        });

        for (const tm of state.teamMatches) {
            if (!tm.team_a_id || !tm.team_b_id || String(tm.id || '').startsWith('tm_training_')) continue;
            const existingTmSubs = state.subMatches.filter((sm) => sm.team_match_id === tm.id);
            for (let lvl = 1; lvl <= levelsCount; lvl++) {
                const exists = existingTmSubs.find((sm) => sm.level_index === lvl);
                if (!exists && existingTmSubs.length < levelsCount) {
                    state.subMatches.push({
                        id: `${tm.id}_l${lvl}_${Date.now().toString(36)}`,
                        team_match_id: tm.id,
                        level_index: lvl,
                        pair_a_id: pairLookup.get(`${tm.team_a_id}:${lvl}`) || null,
                        pair_b_id: pairLookup.get(`${tm.team_b_id}:${lvl}`) || null,
                        sets: [{ a: 0, b: 0 }],
                        status: 'upcoming',
                        winner_override: null,
                        format_override: null
                    });
                } else if (exists) {
                    const lvlA = Number(exists.format_override?.levelA) || lvl;
                    const lvlB = Number(exists.format_override?.levelB) || lvl;
                    exists.pair_a_id = pairLookup.get(`${tm.team_a_id}:${lvlA}`) || exists.pair_a_id;
                    exists.pair_b_id = pairLookup.get(`${tm.team_b_id}:${lvlB}`) || exists.pair_b_id;
                }
            }
        }

        return this._write(state);
    }

    async replaceRoundRobinSchedule(newTeamMatches, newSubMatches) {
        const state = this._read();
        const oldRrIds = new Set(
            state.teamMatches
                .filter((tm) => (tm.stage || 'round_robin') === 'round_robin')
                .map((tm) => tm.id)
        );
        const playoffMatches = state.teamMatches.filter((tm) => tm.stage === 'playoff');
        const playoffSubs = state.subMatches.filter((sm) => !oldRrIds.has(sm.team_match_id));

        state.teamMatches = [...deepClone(newTeamMatches), ...playoffMatches];
        state.subMatches = [...deepClone(newSubMatches), ...playoffSubs];
        return this._write(state);
    }

    async createTeamMatch(teamMatch, newSubMatches) {
        const state = this._read();
        state.teamMatches.push(deepClone(teamMatch));
        state.subMatches.push(...deepClone(newSubMatches));
        return this._write(state);
    }

    async updateTeamMatch(teamMatchId, patch) {
        const state = this._read();
        const idx = state.teamMatches.findIndex((tm) => tm.id === teamMatchId);
        if (idx >= 0) {
            state.teamMatches[idx] = { ...state.teamMatches[idx], ...patch };
        }
        return this._write(state);
    }

    async deleteTeamMatch(teamMatchId) {
        const state = this._read();
        state.teamMatches = state.teamMatches.filter((tm) => tm.id !== teamMatchId);
        state.subMatches = state.subMatches.filter((sm) => sm.team_match_id !== teamMatchId);
        return this._write(state);
    }

    async updateSubMatch(subMatchId, patch) {
        const state = this._read();
        const idx = state.subMatches.findIndex((sm) => sm.id === subMatchId);
        if (idx >= 0) {
            state.subMatches[idx] = { ...state.subMatches[idx], ...patch };
        }
        return this._write(state);
    }

    async importFullState(rawState) {
        const normalized = normalizeState(rawState, this.tournamentId);
        return this._write(normalized);
    }

    async submitRegistration(rawForm, overrideStatus = 'pending') {
        const clean = sanitizeRegistrationPayload(rawForm);
        const state = this._read();
        if (state.tournament?.config?.registrationOpen === false && overrideStatus !== 'approved') {
            throw new Error('Biểu mẫu đăng ký hiện đã tạm đóng bởi Ban Tổ Chức.');
        }
        const entry = {
            id: `reg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            tournament_id: this.tournamentId,
            ...clean,
            status: ['pending', 'approved', 'rejected'].includes(overrideStatus) ? overrideStatus : 'pending',
            created_at: new Date().toISOString()
        };
        const currentRegs = Array.isArray(state.registrations) ? state.registrations : [];
        state.registrations = [entry, ...currentRegs];
        this._write(state);
        return { ok: true, entry };
    }

    async fetchRegistrations() {
        const state = this._read();
        return {
            rows: Array.isArray(state.registrations) ? state.registrations : [],
            tableMissing: false
        };
    }

    async updateRegistration(regId, patch) {
        const state = this._read();
        const regs = Array.isArray(state.registrations) ? state.registrations : [];
        state.registrations = regs.map((r) => (r.id === regId ? { ...r, ...patch } : r));
        this._write(state);
        return { rows: state.registrations, tableMissing: false };
    }

    async deleteRegistration(regId) {
        const state = this._read();
        const regs = Array.isArray(state.registrations) ? state.registrations : [];
        state.registrations = regs.filter((r) => r.id !== regId);
        this._write(state);
        return { rows: state.registrations, tableMissing: false };
    }

    async createOrGetStream({ courtId, teamMatchId, subMatchId = null, publisherId = 'LOCAL-DEVICE' }) {
        const state = this._read();
        const active = (state.matchStreams || []).find(
            (s) => s.court_id === courtId && ['created', 'connecting', 'live', 'interrupted', 'ending'].includes(s.status)
        );
        if (active) {
            if (active.team_match_id === teamMatchId && (active.sub_match_id || null) === (subMatchId || null)) {
                return { stream: active, reused: true };
            }
            throw new Error(`Court ${courtId} đang có phiên live khác (${active.room_name}). Hãy kết thúc phiên cũ trước.`);
        }
        const stream = {
            id: `str_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            tournament_id: this.tournamentId,
            court_id: courtId,
            team_match_id: teamMatchId,
            sub_match_id: subMatchId || null,
            provider: 'livekit',
            room_name: `court-${courtId}-${teamMatchId}${subMatchId ? `-${subMatchId}` : ''}`,
            publisher_id: publisherId,
            status: 'created',
            is_public: true,
            created_at: new Date().toISOString()
        };
        state.matchStreams = [stream, ...(state.matchStreams || [])];
        this._write(state);
        return { stream, reused: false };
    }

    async startLiveStream(streamId, publisherId) {
        const state = this._read();
        const nowIso = new Date().toISOString();
        let target = null;
        state.matchStreams = (state.matchStreams || []).map((s) => {
            if (s.id !== streamId) return s;
            target = { ...s, status: 'live', started_at: s.started_at || nowIso, publisher_id: publisherId || s.publisher_id };
            return target;
        });
        if (!target) throw new Error('Không tìm thấy phiên live.');
        const rec = {
            id: `rec_${Date.now().toString(36)}`,
            tournament_id: this.tournamentId,
            team_match_id: target.team_match_id,
            sub_match_id: target.sub_match_id || null,
            stream_id: streamId,
            status: 'recording',
            started_at: nowIso,
            created_at: nowIso
        };
        state.matchRecordings = [rec, ...(state.matchRecordings || [])];
        this._write(state);
        return { stream: target, recording: rec };
    }

    async stopLiveStream(streamId) {
        const state = this._read();
        const nowIso = new Date().toISOString();
        let target = null;
        state.matchStreams = (state.matchStreams || []).map((s) => {
            if (s.id !== streamId) return s;
            target = { ...s, status: 'ended', ended_at: nowIso };
            return target;
        });
        state.matchRecordings = (state.matchRecordings || []).map((r) =>
            r.stream_id === streamId && r.status === 'recording'
                ? { ...r, status: 'processing', ended_at: nowIso }
                : r
        );
        this._write(state);
        return { stream: target };
    }

    async getPublisherToken() {
        throw new Error('Chế độ Demo Local chỉ mô phỏng trạng thái. Hãy kết nối Supabase + LiveKit Edge Functions để phát video thật.');
    }

    async getViewerToken() {
        throw new Error('Chế độ Demo Local chưa có luồng WebRTC LiveKit.');
    }

    async deleteRecording(recordingId) {
        const state = this._read();
        state.matchRecordings = (state.matchRecordings || []).filter((r) => r.id !== recordingId);
        this._write(state);
        return this._read();
    }

    async fetchArchives() {
        const state = this._read();
        return { rows: Array.isArray(state.archives) ? state.archives : [], tableMissing: false };
    }

    async saveArchive(entry) {
        const state = this._read();
        const list = Array.isArray(state.archives) ? state.archives : [];
        state.archives = [entry, ...list];
        this._write(state);
        return { rows: state.archives, tableMissing: false };
    }

    async deleteArchive(archiveId) {
        const state = this._read();
        state.archives = (state.archives || []).filter((a) => a.id !== archiveId);
        this._write(state);
        return { rows: state.archives, tableMissing: false };
    }
}

/**
 * Supabase Cloud Store — Public read via RLS, Single-Admin write via Auth + admin_users table,
 * and live Realtime synchronization across all connected viewers.
 */
class SupabaseStore {
    constructor(url, anonKey, tournamentId) {
        this.mode = 'supabase';
        this.url = url;
        this.anonKey = anonKey;
        this.tournamentId = tournamentId;
        this.supabase = null;
        this.listeners = new Set();
        this.authListeners = new Set();
        this.channel = null;
        this.refreshTimer = null;
        this.isAdminCached = false;
    }

    async init() {
        const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
        this.supabase = createClient(this.url, this.anonKey, {
            auth: {
                persistSession: true,
                autoRefreshToken: true,
                detectSessionInUrl: false
            }
        });

        this.supabase.auth.onAuthStateChange(async () => {
            const authState = await this.getAuthState();
            for (const cb of this.authListeners) cb(authState.isAdmin, authState);
        });
    }

    async _checkAdminRecord(userId) {
        if (!userId) return false;
        const { data, error } = await this.supabase
            .from('admin_users')
            .select('user_id')
            .eq('user_id', userId)
            .maybeSingle();
        if (error) {
            console.warn('Admin verification check failed:', error.message);
            return false;
        }
        return Boolean(data?.user_id);
    }

    async getAuthState() {
        const { data } = await this.supabase.auth.getSession();
        const session = data?.session;
        if (!session?.user) {
            this.isAdminCached = false;
            return { isAdmin: false, email: null };
        }
        const verified = await this._checkAdminRecord(session.user.id);
        this.isAdminCached = verified;
        return {
            isAdmin: verified,
            email: session.user.email || null
        };
    }

    async signInAdmin({ email, password }) {
        const targetEmail = (email || APP_CONFIG.ADMIN_EMAIL || '').trim();
        if (!targetEmail) {
            throw new Error('Vui lòng nhập Email Admin (hoặc cấu hình sẵn ADMIN_EMAIL trong js/config.js).');
        }
        if (!password) {
            throw new Error('Vui lòng nhập Mật khẩu quản trị.');
        }

        const { data, error } = await this.supabase.auth.signInWithPassword({
            email: targetEmail,
            password
        });
        if (error) {
            throw new Error('Đăng nhập thất bại: Sai email hoặc mật khẩu.');
        }

        const verified = await this._checkAdminRecord(data.user?.id);
        if (!verified) {
            await this.supabase.auth.signOut();
            throw new Error('Tài khoản này không có quyền Admin trong bảng admin_users.');
        }

        this.isAdminCached = true;
        return { isAdmin: true, email: data.user.email };
    }

    async signOutAdmin() {
        await this.supabase.auth.signOut();
        this.isAdminCached = false;
    }

    onAuthChange(cb) {
        this.authListeners.add(cb);
        return () => this.authListeners.delete(cb);
    }

    async fetchState() {
        const { data: tourney, error: tErr } = await this.supabase
            .from('tournaments')
            .select('*')
            .eq('id', this.tournamentId)
            .maybeSingle();

        if (tErr) throw new Error(`Không thể tải dữ liệu giải đấu: ${tErr.message}`);

        if (!tourney) {
            return {
                isUninitialized: true,
                tournament: {
                    id: this.tournamentId,
                    name: 'VaciF PickleBeer 2026 Team League',
                    subtitle: 'Giải đồng đội VACIF • Chưa khởi tạo dữ liệu giải đấu',
                    status: 'upcoming',
                    config: normalizeConfig(null),
                    updated_at: new Date().toISOString()
                },
                teams: [],
                teamPairs: [],
                teamMatches: [],
                subMatches: []
            };
        }

        const [teamsRes, matchesRes, courtsRes, streamsRes, recordingsRes] = await Promise.all([
            this.supabase
                .from('teams')
                .select('*')
                .eq('tournament_id', this.tournamentId)
                .order('seed_order', { ascending: true }),
            this.supabase
                .from('team_matches')
                .select('*')
                .eq('tournament_id', this.tournamentId)
                .order('round_number', { ascending: true })
                .order('sort_order', { ascending: true }),
            this.supabase
                .from('courts')
                .select('*')
                .eq('tournament_id', this.tournamentId)
                .order('sort_order', { ascending: true }),
            this.supabase
                .from('match_streams')
                .select('*')
                .eq('tournament_id', this.tournamentId)
                .order('created_at', { ascending: false })
                .limit(100),
            this.supabase
                .from('match_recordings')
                .select('*')
                .eq('tournament_id', this.tournamentId)
                .order('created_at', { ascending: false })
                .limit(200)
        ]);

        if (teamsRes.error) throw teamsRes.error;
        if (matchesRes.error) throw matchesRes.error;

        const teams = teamsRes.data || [];
        const teamMatches = matchesRes.data || [];
        const teamIds = teams.map((t) => t.id);
        const matchIds = teamMatches.map((m) => m.id);

        const [pairsRes, subsRes] = await Promise.all([
            teamIds.length > 0
                ? this.supabase.from('team_pairs').select('*').in('team_id', teamIds).order('level_index', { ascending: true })
                : Promise.resolve({ data: [], error: null }),
            matchIds.length > 0
                ? this.supabase.from('sub_matches').select('*').in('team_match_id', matchIds).order('level_index', { ascending: true })
                : Promise.resolve({ data: [], error: null })
        ]);

        if (pairsRes.error) throw pairsRes.error;
        if (subsRes.error) throw subsRes.error;

        const courts = !courtsRes.error && Array.isArray(courtsRes.data) && courtsRes.data.length > 0
            ? courtsRes.data
            : defaultCourts(this.tournamentId);

        return {
            isUninitialized: false,
            tournament: {
                ...tourney,
                config: normalizeConfig(tourney.config)
            },
            teams,
            teamPairs: pairsRes.data || [],
            teamMatches,
            subMatches: subsRes.data || [],
            courts,
            matchStreams: !streamsRes.error && Array.isArray(streamsRes.data) ? streamsRes.data : [],
            matchRecordings: !recordingsRes.error && Array.isArray(recordingsRes.data) ? recordingsRes.data : [],
            liveTablesMissing: Boolean(streamsRes.error || recordingsRes.error)
        };
    }

    subscribe(cb) {
        this.listeners.add(cb);

        if (!this.channel && this.supabase) {
            const scheduleRefresh = () => {
                clearTimeout(this.refreshTimer);
                this.refreshTimer = setTimeout(async () => {
                    try {
                        const latest = await this.fetchState();
                        for (const listener of this.listeners) listener(latest);
                    } catch (err) {
                        console.warn('Realtime refresh failed:', err);
                    }
                }, 150);
            };

            this.channel = this.supabase
                .channel(`league-realtime-${this.tournamentId}`)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'tournaments' }, scheduleRefresh)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'teams' }, scheduleRefresh)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'team_pairs' }, scheduleRefresh)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'team_matches' }, scheduleRefresh)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'sub_matches' }, scheduleRefresh)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'courts' }, scheduleRefresh)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'match_streams' }, scheduleRefresh)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'match_recordings' }, scheduleRefresh)
                .subscribe();
        }

        return () => {
            this.listeners.delete(cb);
            if (this.listeners.size === 0 && this.channel) {
                this.supabase.removeChannel(this.channel);
                this.channel = null;
            }
        };
    }

    async _ensureSucceeded(res, label) {
        if (res.error) {
            throw new Error(`${label}: ${res.error.message}`);
        }
        return res.data;
    }

    async updateTournament(patch) {
        const current = await this.fetchState();
        const merged = {
            id: this.tournamentId,
            name: patch.name ?? current.tournament.name,
            subtitle: patch.subtitle ?? current.tournament.subtitle,
            status: patch.status ?? current.tournament.status,
            config: normalizeConfig(patch.config ? { ...current.tournament.config, ...patch.config } : current.tournament.config)
        };
        await this._ensureSucceeded(
            await this.supabase.from('tournaments').upsert(merged),
            'Cập nhật giải đấu'
        );
        return this.fetchState();
    }

    async saveTeamAndPairs(team, pairs) {
        await this._ensureSucceeded(
            await this.supabase.from('teams').upsert(team),
            'Lưu thông tin đội'
        );
        if (pairs.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('team_pairs').upsert(pairs),
                'Lưu danh sách cặp'
            );
        }
        return this.fetchState();
    }

    async saveAllRoster(nextTeams, nextPairs, removedTeamIds = [], removedPairIds = []) {
        // Preserve exact player lineup on already live/completed/scored matches BEFORE overwriting team_pairs
        const prevState = await this.fetchState();
        const frozenSubs = collectLineupSnapshotsForPlayedMatches(prevState.teamMatches, prevState.subMatches, prevState.teamPairs);
        if (frozenSubs.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('sub_matches').upsert(frozenSubs),
                'Chốt đội hình các trận đã thi đấu'
            );
        }

        if (removedTeamIds.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('teams').delete().in('id', removedTeamIds),
                'Xóa đội dư'
            );
        }
        if (removedPairIds.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('team_pairs').delete().in('id', removedPairIds),
                'Xóa cặp dư'
            );
        }
        if (nextTeams.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('teams').upsert(nextTeams),
                'Cập nhật danh sách đội'
            );
        }
        if (nextPairs.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('team_pairs').upsert(nextPairs),
                'Cập nhật cặp đấu'
            );
        }

        // Sync sub_matches against current levelsCount & pair links
        const state = await this.fetchState();
        const levelsCount = Math.max(1, Number(state.tournament.config?.levelsCount) || 3);
        const pairLookup = new Map(nextPairs.map((p) => [`${p.team_id}:${p.level_index}`, p.id]));

        const extraSubIds = state.subMatches
            .filter((sm) => sm.level_index > levelsCount)
            .map((sm) => sm.id);

        if (extraSubIds.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('sub_matches').delete().in('id', extraSubIds),
                'Xóa trận level thừa'
            );
        }

        const subUpserts = [];
        for (const tm of state.teamMatches) {
            if (!tm.team_a_id || !tm.team_b_id || String(tm.id || '').startsWith('tm_training_')) continue;
            const existingTmSubs = state.subMatches.filter((sm) => sm.team_match_id === tm.id);
            for (let lvl = 1; lvl <= levelsCount; lvl++) {
                const existing = existingTmSubs.find((sm) => sm.level_index === lvl);
                if (!existing && existingTmSubs.length < levelsCount) {
                    subUpserts.push({
                        id: `${tm.id}_l${lvl}_${Date.now().toString(36)}`,
                        team_match_id: tm.id,
                        level_index: lvl,
                        pair_a_id: pairLookup.get(`${tm.team_a_id}:${lvl}`) || null,
                        pair_b_id: pairLookup.get(`${tm.team_b_id}:${lvl}`) || null,
                        sets: [{ a: 0, b: 0 }],
                        status: 'upcoming',
                        winner_override: null,
                        format_override: null
                    });
                } else if (existing) {
                    const lvlA = Number(existing.format_override?.levelA) || lvl;
                    const lvlB = Number(existing.format_override?.levelB) || lvl;
                    const pairAId = pairLookup.get(`${tm.team_a_id}:${lvlA}`) || null;
                    const pairBId = pairLookup.get(`${tm.team_b_id}:${lvlB}`) || null;
                    if (existing.pair_a_id !== pairAId || existing.pair_b_id !== pairBId) {
                        subUpserts.push({
                            ...existing,
                            pair_a_id: pairAId,
                            pair_b_id: pairBId
                        });
                    }
                }
            }
        }

        if (subUpserts.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('sub_matches').upsert(subUpserts),
                'Đồng bộ các trận theo Level'
            );
        }

        return this.fetchState();
    }

    async replaceRoundRobinSchedule(newTeamMatches, newSubMatches) {
        await this._ensureSucceeded(
            await this.supabase
                .from('team_matches')
                .delete()
                .eq('tournament_id', this.tournamentId)
                .eq('stage', 'round_robin'),
            'Xóa lịch vòng tròn cũ'
        );

        if (newTeamMatches.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('team_matches').insert(newTeamMatches),
                'Tạo lịch vòng tròn mới'
            );
        }
        if (newSubMatches.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('sub_matches').insert(newSubMatches),
                'Tạo các trận cặp vòng tròn'
            );
        }
        return this.fetchState();
    }

    async createTeamMatch(teamMatch, newSubMatches) {
        await this._ensureSucceeded(
            await this.supabase.from('team_matches').insert(teamMatch),
            'Thêm trận đấu'
        );
        if (newSubMatches.length > 0) {
            await this._ensureSucceeded(
                await this.supabase.from('sub_matches').insert(newSubMatches),
                'Thêm trận cặp'
            );
        }
        return this.fetchState();
    }

    async updateTeamMatch(teamMatchId, patch) {
        await this._ensureSucceeded(
            await this.supabase.from('team_matches').update(patch).eq('id', teamMatchId),
            'Cập nhật trận đấu'
        );
        return this.fetchState();
    }

    async deleteTeamMatch(teamMatchId) {
        await this._ensureSucceeded(
            await this.supabase.from('team_matches').delete().eq('id', teamMatchId),
            'Xóa trận đấu'
        );
        return this.fetchState();
    }

    async updateSubMatch(subMatchId, patch) {
        await this._ensureSucceeded(
            await this.supabase.from('sub_matches').update(patch).eq('id', subMatchId),
            'Cập nhật tỉ số set'
        );
        return this.fetchState();
    }

    async importFullState(rawState) {
        const normalized = normalizeState(rawState, this.tournamentId);
        // Clean existing tournament children and re-insert atomically per table
        await this._ensureSucceeded(
            await this.supabase.from('tournaments').upsert({
                ...normalized.tournament,
                id: this.tournamentId
            }),
            'Import giải đấu'
        );

        await this._ensureSucceeded(
            await this.supabase.from('team_matches').delete().eq('tournament_id', this.tournamentId),
            'Làm sạch lịch cũ'
        );
        await this._ensureSucceeded(
            await this.supabase.from('teams').delete().eq('tournament_id', this.tournamentId),
            'Làm sạch đội cũ'
        );

        const teams = normalized.teams.map((t) => ({ ...t, tournament_id: this.tournamentId }));
        if (teams.length > 0) {
            await this._ensureSucceeded(await this.supabase.from('teams').insert(teams), 'Import đội');
        }
        if (normalized.teamPairs.length > 0) {
            await this._ensureSucceeded(await this.supabase.from('team_pairs').insert(normalized.teamPairs), 'Import cặp đấu');
        }

        const teamMatches = normalized.teamMatches.map((tm) => ({ ...tm, tournament_id: this.tournamentId }));
        if (teamMatches.length > 0) {
            await this._ensureSucceeded(await this.supabase.from('team_matches').insert(teamMatches), 'Import lịch đấu');
        }
        if (normalized.subMatches.length > 0) {
            await this._ensureSucceeded(await this.supabase.from('sub_matches').insert(normalized.subMatches), 'Import tỉ số');
        }

        return this.fetchState();
    }

    _isMissingRegistrationsTable(error) {
        if (!error) return false;
        const msg = String(error.message || '').toLowerCase();
        return error.code === '42P01'
            || error.code === 'PGRST205'
            || msg.includes('player_registrations') && (msg.includes('does not exist') || msg.includes('schema cache'));
    }

    async submitRegistration(rawForm, overrideStatus = 'pending') {
        const clean = sanitizeRegistrationPayload(rawForm);
        const entry = {
            id: `reg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            tournament_id: this.tournamentId,
            ...clean,
            status: ['pending', 'approved', 'rejected'].includes(overrideStatus) ? overrideStatus : 'pending'
        };
        // Important: omit .select() so anonymous INSERT succeeds even while SELECT is restricted to Admins by RLS.
        const { error } = await this.supabase.from('player_registrations').insert(entry);
        if (error) {
            if (this._isMissingRegistrationsTable(error)) {
                throw new Error('Bảng đăng ký chưa được tạo trên Supabase — Admin vui lòng chạy SQL tạo bảng player_registrations.');
            }
            throw new Error(`Không thể gửi đăng ký: ${error.message}`);
        }
        return { ok: true, entry: { ...entry, created_at: new Date().toISOString() } };
    }

    async fetchRegistrations() {
        const { data, error } = await this.supabase
            .from('player_registrations')
            .select('*')
            .eq('tournament_id', this.tournamentId)
            .order('created_at', { ascending: false });

        if (error) {
            if (this._isMissingRegistrationsTable(error)) {
                return { rows: [], tableMissing: true };
            }
            throw new Error(`Không thể tải danh sách đăng ký: ${error.message}`);
        }
        return { rows: data || [], tableMissing: false };
    }

    async updateRegistration(regId, patch) {
        await this._ensureSucceeded(
            await this.supabase.from('player_registrations').update(patch).eq('id', regId),
            'Cập nhật đơn đăng ký'
        );
        return this.fetchRegistrations();
    }

    async deleteRegistration(regId) {
        await this._ensureSucceeded(
            await this.supabase.from('player_registrations').delete().eq('id', regId),
            'Xóa đơn đăng ký'
        );
        return this.fetchRegistrations();
    }

    async _invokeLiveFunction(fnName, payload, requireAuth = true) {
        const { data: sessionData } = await this.supabase.auth.getSession();
        const accessToken = sessionData?.session?.access_token;
        if (requireAuth && !accessToken) {
            throw new Error('Phiên đăng nhập Admin đã hết hạn. Vui lòng đăng nhập lại.');
        }

        const res = await fetch(`${this.url.replace(/\/$/, '')}/functions/v1/${fnName}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                apikey: this.anonKey,
                Authorization: `Bearer ${accessToken || this.anonKey}`
            },
            body: JSON.stringify(payload || {})
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data?.error || `Edge Function ${fnName} failed (${res.status})`);
        }
        return data;
    }

    async createOrGetStream({ courtId, teamMatchId, subMatchId = null, publisherId = '' }) {
        return this._invokeLiveFunction('livekit-stream', {
            action: 'create',
            tournamentId: this.tournamentId,
            courtId,
            teamMatchId,
            subMatchId,
            publisherId
        }, true);
    }

    async startLiveStream(streamId, publisherId = '') {
        return this._invokeLiveFunction('livekit-stream', {
            action: 'start',
            streamId,
            publisherId
        }, true);
    }

    async stopLiveStream(streamId) {
        return this._invokeLiveFunction('livekit-stream', {
            action: 'stop',
            streamId
        }, true);
    }

    async getPublisherToken(streamId, deviceId = '') {
        return this._invokeLiveFunction('livekit-token', {
            streamId,
            role: 'publisher',
            deviceId
        }, true);
    }

    async getViewerToken(streamId, deviceId = '') {
        return this._invokeLiveFunction('livekit-token', {
            streamId,
            role: 'viewer',
            deviceId
        }, false);
    }

    async deleteRecording(recordingId) {
        await this._ensureSucceeded(
            await this.supabase.from('match_recordings').delete().eq('id', recordingId),
            'Xóa video trận đấu'
        );
        return this.fetchState();
    }

    _isMissingArchivesTable(error) {
        if (!error) return false;
        const msg = String(error.message || '').toLowerCase();
        return error.code === '42P01'
            || error.code === 'PGRST205'
            || (msg.includes('tournament_archives') && (msg.includes('does not exist') || msg.includes('schema cache')));
    }

    async fetchArchives() {
        const { data, error } = await this.supabase
            .from('tournament_archives')
            .select('*')
            .eq('tournament_id', this.tournamentId)
            .order('archived_at', { ascending: false });
        if (error) {
            if (this._isMissingArchivesTable(error)) {
                return { rows: [], tableMissing: true };
            }
            throw new Error(`Không thể tải lịch sử tour: ${error.message}`);
        }
        return { rows: data || [], tableMissing: false };
    }

    async saveArchive(entry) {
        const row = {
            ...entry,
            tournament_id: this.tournamentId
        };
        const { error } = await this.supabase.from('tournament_archives').insert(row);
        if (error) {
            if (this._isMissingArchivesTable(error)) {
                throw new Error('Bảng tournament_archives chưa được tạo trên Supabase. Hãy chạy file supabase/tournament_archives_migration.sql.');
            }
            throw new Error(`Không thể lưu lịch sử tour: ${error.message}`);
        }
        return this.fetchArchives();
    }

    async deleteArchive(archiveId) {
        await this._ensureSucceeded(
            await this.supabase.from('tournament_archives').delete().eq('id', archiveId),
            'Xóa lịch sử tour'
        );
        return this.fetchArchives();
    }
}

export function createStore() {
    const url = (APP_CONFIG.SUPABASE_URL || '').trim();
    const anonKey = (APP_CONFIG.SUPABASE_ANON_KEY || '').trim();
    const tournamentId = (APP_CONFIG.TOURNAMENT_ID || 'main').trim();
    const forceLocalDemo = typeof window !== 'undefined'
        && ['1', 'true', 'local'].includes((new URLSearchParams(window.location.search).get('demo') || '').toLowerCase());

    if (!forceLocalDemo && url && anonKey) {
        return new SupabaseStore(url, anonKey, tournamentId);
    }
    return new LocalStore(tournamentId);
}
