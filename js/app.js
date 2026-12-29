import { createInitialDemoState } from './demo-data.js';
import { createStore } from './store.js';
import {
    applyCourtDragDrop,
    applyRallyOutcomeToSet,
    buildPlayerSelectOptionsHtml,
    buildRegisteredPlayerCatalog,
    buildResizedRoster,
    buildTeamMatchSubMatches,
    buildTrainingMatchSubMatch,
    calculateStandings,
    combineScheduleValue,
    createRallyLogEntry,
    escapeHtml,
    evaluateSubMatch,
    evaluateTeamMatch,
    findDuplicateRosterPlayers,
    formatDateToDDMMYYYY,
    generateRoundRobinSchedule,
    getSkillLevelRank,
    getSubMatchStatusRank,
    normalizeConfig,
    normalizeLevelOrder,
    normalizeRallyState,
    normalizeSetPlayerStats,
    normalizeSetRallyLogs,
    normalizeSkillLevel,
    parseDateToISO,
    reconcileTeamPairsDisplayNames,
    resolveCatalogPlayerValue,
    resolveSubMatchPairPlayers,
    sanitizeRegistrationPayload,
    selectRallyRole,
    snapshotSubMatchLineup,
    swapRallyCourtOrder,
    syncTeamPairsWithRegistrationChange,
    toggleRallyFixedOrder
} from './tournament-engine.js';
import {
    REGISTRATION_TABLE_SQL,
    renderAdminLoginModal,
    renderAdminTab,
    renderEditRegistrationModal,
    renderLiveCameraOverlay,
    renderLiveHudScoreboardHtml
} from './ui-admin.js';
import {
    LivePublisherController,
    LiveTvViewerController,
    getOrCreateDeviceId
} from './live-client.js';
import {
    renderArchiveBanner,
    renderAwardsTab,
    renderAwardsVisibilityBar,
    renderHistoryTab,
    renderLiveSpotlight,
    renderMatchesTab,
    renderRegisterPage,
    renderRulesTab,
    renderStandingsTab,
    renderSubMatchHistoryModal,
    renderTeamDetailModal,
    renderTeamMatchDetailModal,
    renderTeamsTab,
    renderTvCourtScoreboardHtml,
    renderTvModeView,
    normalizeCourtCode
} from './ui-public.js';

const store = createStore();

function generateSessionMaskSeed() {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        const arr = new Uint32Array(1);
        crypto.getRandomValues(arr);
        return (arr[0] % 999983) + 1;
    }
    return Math.floor(Math.random() * 999983) + 1;
}

const VALID_TABS = new Set(['standings', 'matches', 'teams', 'rules', 'history', 'admin']);
const VALID_ADMIN_SUBTABS = new Set(['scores', 'live', 'teams', 'schedule', 'registrations', 'settings']);

function isRegisterPageMode() {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return ['1', 'true', 'yes'].includes((params.get('register') || '').toLowerCase())
        || params.get('page') === 'register'
        || window.location.hash === '#register';
}

function parseTabFromHash() {
    if (typeof window === 'undefined' || isRegisterPageMode()) {
        return { tab: 'standings', adminSubtab: 'scores', tvMode: false, tvCourtId: null };
    }
    const params = new URLSearchParams(window.location.search);
    const tvQuery = ['1', 'true', 'yes'].includes((params.get('tv') || '').toLowerCase());
    const courtQuery = params.get('court') ? normalizeCourtCode(params.get('court')) : null;
    const raw = String(window.location.hash || '').replace(/^#\/?/, '').trim().toLowerCase();
    if (raw === 'tv' || raw.startsWith('tv/court/') || tvQuery) {
        const courtFromHash = raw.startsWith('tv/court/')
            ? normalizeCourtCode(raw.slice('tv/court/'.length))
            : null;
        return { tab: 'standings', adminSubtab: 'scores', tvMode: true, tvCourtId: courtFromHash || courtQuery || null };
    }
    if (!raw) return { tab: 'standings', adminSubtab: 'scores', tvMode: false, tvCourtId: null };
    const parts = raw.split('/');
    const [tabPart, subPart, extra1, extra2] = parts;
    const tab = VALID_TABS.has(tabPart) ? tabPart : 'standings';
    const adminSubtab = VALID_ADMIN_SUBTABS.has(subPart) ? subPart : 'scores';
    const controllerMatchId = tab === 'admin' && adminSubtab === 'live' && extra1 === 'controller' ? (extra2 || '') : null;
    return { tab, adminSubtab, tvMode: false, tvCourtId: null, controllerMatchId };
}

function syncUrlHashWithTab(replace = false) {
    if (typeof window === 'undefined' || isRegisterPageMode()) return;
    let nextHash = `#${appState.activeTab || 'standings'}`;
    if (appState.tvMode) {
        nextHash = appState.tvCourtId ? `#tv/court/${appState.tvCourtId}` : '#tv';
    } else if (appState.activeTab === 'admin') {
        if (appState.adminState.subtab === 'live' && appState.adminState.liveController?.open) {
            nextHash = appState.adminState.liveController.teamMatchId
                ? `#admin/live/controller/${appState.adminState.liveController.teamMatchId}`
                : '#admin/live/controller';
        } else {
            nextHash = `#admin/${appState.adminState.subtab || 'scores'}`;
        }
    }
    if (window.location.hash === nextHash) return;
    if (replace && typeof window.history?.replaceState === 'function') {
        window.history.replaceState(null, '', nextHash);
    } else if (typeof window.history?.pushState === 'function') {
        window.history.pushState(null, '', nextHash);
    } else {
        window.location.hash = nextHash;
    }
}

const initialRoute = parseTabFromHash();

const appState = {
    data: null,
    isAdmin: false,
    adminEmail: null,
    activeTab: initialRoute.tab,
    viewingArchive: null,
    tvMode: initialRoute.tvMode,
    tvCourtId: initialRoute.tvCourtId || null,
    sessionMaskSeed: generateSessionMaskSeed(),
    teamsQuery: '',
    awardsFilters: {
        teamId: 'all',
        query: ''
    },
    filters: {
        status: 'all',
        round: 'all',
        teamId: 'all',
        query: ''
    },
    adminState: {
        subtab: initialRoute.adminSubtab,
        selectedMatchId: null,
        addMatchMode: 'team',
        expandedSubs: {},
        lineupEditSubs: {},
        rallyBySet: {},
        rallyUndoBySet: {},
        registrations: [],
        registrationsTableMissing: false,
        archives: [],
        archivesTableMissing: false,
        regQuery: '',
        regStatusFilter: 'all',
        liveController: {
            open: initialRoute.controllerMatchId !== null && initialRoute.controllerMatchId !== undefined,
            courtId: '01',
            teamMatchId: initialRoute.controllerMatchId || '',
            subMatchId: '',
            setIdx: 0,
            swapSides: false,
            swapPairA: false,
            swapPairB: false,
            facingMode: 'environment',
            micEnabled: true,
            hasPreview: false,
            connectionState: 'idle',
            busy: false
        }
    },
    registerState: {
        submitting: false,
        error: '',
        submittedReceipt: null
    },
    modal: null,
    loading: true,
    error: null
};

const pendingSubSaves = new Map();
const activeSavePromises = new Map();
let deferredRender = false;
let confirmResolver = null;

const livePublisher = new LivePublisherController({
    onStateChange: (info) => {
        if (!appState.adminState?.liveController) return;
        appState.adminState.liveController.facingMode = info.facingMode;
        appState.adminState.liveController.micEnabled = info.micEnabled;
        appState.adminState.liveController.hasPreview = info.hasPreview;
        appState.adminState.liveController.connectionState = info.connectionState;
    }
});

const liveTvViewer = new LiveTvViewerController({
    onStateChange: (info) => {
        const statusEl = document.getElementById('tv-video-conn-status');
        const placeholderEl = document.getElementById('tv-video-placeholder');
        const pillEl = document.getElementById('tv-live-pill');
        const tvShell = document.querySelector('.tv-court-shell');
        const courtCode = tvShell?.dataset?.tvCourt || '';
        if (statusEl) {
            const labels = {
                idle: 'Chưa có camera phát',
                waiting: 'Đang chờ tín hiệu camera...',
                connecting: 'Đang kết nối luồng video...',
                reconnecting: 'Mất kết nối — đang tự động kết nối lại...',
                live: 'Đang phát trực tiếp (WebRTC)'
            };
            statusEl.textContent = labels[info.state] || info.state;
        }
        if (pillEl && courtCode) {
            if (info.state === 'live') {
                pillEl.className = 'tag tag-status-live';
                pillEl.innerHTML = `<span class="pulse-dot"></span>LIVE · COURT ${courtCode}`;
            } else if (info.state === 'idle' || info.state === 'waiting') {
                pillEl.className = 'tag tag-round';
                pillEl.textContent = `CHỜ PHÁT · COURT ${courtCode}`;
            }
        }
        if (placeholderEl) {
            placeholderEl.classList.toggle('hidden', info.state === 'live');
        }
    }
});

let pendingTvStreamId = null;
let tvCourtPollTimer = null;

const tvMultiViewers = new Map();
const pendingTvMultiStreams = new Map();

async function syncMultiTvCourtConnections() {
    if (!appState.tvMode || appState.tvCourtId || !appState.data) {
        for (const viewer of tvMultiViewers.values()) {
            await viewer.disconnect();
        }
        tvMultiViewers.clear();
        pendingTvMultiStreams.clear();
        return;
    }

    const courtEls = Array.from(document.querySelectorAll('[data-tv-multi-court]'));
    const activeCodes = new Set(courtEls.map((el) => el.getAttribute('data-tv-multi-court')).filter(Boolean));
    for (const [code, viewer] of tvMultiViewers.entries()) {
        if (!activeCodes.has(code)) {
            pendingTvMultiStreams.delete(code);
            if (viewer?.currentStreamId) await viewer.disconnect();
            tvMultiViewers.delete(code);
        }
    }

    await Promise.all(Array.from(activeCodes).map(async (code) => {
        const videoEl = document.getElementById(`tv-live-video-${code}`);
        const placeholderEl = document.getElementById(`tv-video-placeholder-${code}`);
        const activeStream = (appState.data.matchStreams || []).find(
            (s) => normalizeCourtCode(s.court_id) === code && s.status === 'live'
        );

        let viewer = tvMultiViewers.get(code);
        if (!activeStream || !videoEl) {
            pendingTvMultiStreams.delete(code);
            if (viewer?.currentStreamId) await viewer.disconnect();
            if (placeholderEl) placeholderEl.classList.remove('hidden');
            return;
        }

        if (!viewer) {
            viewer = new LiveTvViewerController({
                onStateChange: (info) => {
                    const ph = document.getElementById(`tv-video-placeholder-${code}`);
                    if (ph) ph.classList.toggle('hidden', info.state === 'live');
                }
            });
            tvMultiViewers.set(code, viewer);
        }

        // If already live on this stream, nothing to do
        if (viewer.currentStreamId === activeStream.id && viewer.state === 'live' && videoEl.srcObject) {
            return;
        }

        // If currently connecting in-flight, wait for it
        if (pendingTvMultiStreams.get(code) === activeStream.id) {
            return;
        }

        pendingTvMultiStreams.set(code, activeStream.id);
        try {
            const tokenData = await store.getViewerToken(activeStream.id, getOrCreateDeviceId());
            if (pendingTvMultiStreams.get(code) !== activeStream.id) return;
            await viewer.connectAndWatch({
                streamId: activeStream.id,
                url: tokenData.url,
                token: tokenData.token,
                videoEl
            });
        } catch {
            // allow retry on next poll
        } finally {
            if (pendingTvMultiStreams.get(code) === activeStream.id && viewer.state !== 'live') {
                pendingTvMultiStreams.delete(code);
            }
        }
    }));
}

function ensureTvCourtPolling() {
    if (tvCourtPollTimer) {
        clearInterval(tvCourtPollTimer);
        tvCourtPollTimer = null;
    }
    if (!appState.tvMode) return;
    tvCourtPollTimer = setInterval(async () => {
        if (!appState.tvMode) {
            clearInterval(tvCourtPollTimer);
            tvCourtPollTimer = null;
            return;
        }
        if (appState.tvCourtId && liveTvViewer.state === 'live') return;
        try {
            const latest = await store.fetchState();
            appState.data = latest;
            renderMainContent();
        } catch {
            // ignore transient polling error
        }
    }, 3500);
}

async function syncTvCourtVideoConnection() {
    if (!appState.tvMode || !appState.tvCourtId || !appState.data) {
        pendingTvStreamId = null;
        if (liveTvViewer.currentStreamId) {
            await liveTvViewer.disconnect();
        }
        return;
    }
    const normCourt = normalizeCourtCode(appState.tvCourtId);
    const activeStream = (appState.data.matchStreams || []).find(
        (s) => normalizeCourtCode(s.court_id) === normCourt && s.status === 'live'
    );
    const videoEl = document.getElementById('tv-live-video');
    if (!activeStream || !videoEl) {
        pendingTvStreamId = null;
        if (liveTvViewer.currentStreamId) {
            await liveTvViewer.disconnect();
        }
        return;
    }
    if (
        pendingTvStreamId === activeStream.id
        || (liveTvViewer.currentStreamId === activeStream.id && (liveTvViewer.state === 'live' || liveTvViewer.state === 'connecting'))
    ) {
        return;
    }
    pendingTvStreamId = activeStream.id;
    try {
        const tokenData = await store.getViewerToken(activeStream.id, getOrCreateDeviceId());
        if (pendingTvStreamId !== activeStream.id) return;
        await liveTvViewer.connectAndWatch({
            streamId: activeStream.id,
            url: tokenData.url,
            token: tokenData.token,
            videoEl
        });
    } catch (err) {
        if (pendingTvStreamId === activeStream.id) pendingTvStreamId = null;
        const statusEl = document.getElementById('tv-video-conn-status');
        if (statusEl) statusEl.textContent = err.message || 'Không thể kết nối luồng video';
    }
}

function resolveConfirmModal(accepted) {
    const fn = confirmResolver;
    confirmResolver = null;
    if (appState.modal?.type === 'confirm') {
        appState.modal = null;
        renderModal();
    }
    if (typeof fn === 'function') fn(Boolean(accepted));
}

function showConfirmDialog({
    title = 'Xác nhận thao tác',
    message = '',
    confirmLabel = 'Xác nhận',
    cancelLabel = 'Hủy',
    danger = true
}) {
    if (confirmResolver) resolveConfirmModal(false);
    return new Promise((resolve) => {
        confirmResolver = resolve;
        appState.modal = {
            type: 'confirm',
            title,
            message,
            confirmLabel,
            cancelLabel,
            danger
        };
        renderModal();
    });
}

function syncMobileHeaderHeight() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const navEl = document.getElementById('nav-root');
    if (navEl && !navEl.classList.contains('hidden')) {
        const h = window.innerWidth <= 900 ? 0 : (navEl.offsetHeight || 70);
        document.documentElement.style.setProperty('--site-header-h', `${h}px`);
    }
    document.body.classList.remove('mobile-header-hidden');
}

async function loadAdminRegistrations({ rerenderAfter = true } = {}) {
    if (!appState.isAdmin) {
        appState.adminState.registrations = [];
        appState.adminState.registrationsTableMissing = false;
        return;
    }
    try {
        const res = await store.fetchRegistrations();
        appState.adminState.registrations = Array.isArray(res?.rows) ? res.rows : [];
        appState.adminState.registrationsTableMissing = Boolean(res?.tableMissing);
        if (rerenderAfter) renderAll();
    } catch (err) {
        showToast(err.message || 'Không thể tải danh sách đăng ký.', true);
    }
}

function escapeCsvCell(value) {
    const str = String(value ?? '');
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function downloadRegistrationsCsv(rows) {
    const sortedRows = [...(rows || [])].sort((a, b) => {
        const rankDiff = getSkillLevelRank(a.skill_level) - getSkillLevelRank(b.skill_level);
        if (rankDiff !== 0) return rankDiff;
        return String(a.full_name || '').localeCompare(String(b.full_name || ''), 'vi');
    });
    const header = ['#', 'Họ và tên', 'Tên thi đấu', 'Trình độ (Lv1 → Lv3)', 'Trạng thái', 'Thời gian đăng ký'];
    const lines = [
        header.map(escapeCsvCell).join(','),
        ...sortedRows.map((r, idx) => [
            idx + 1,
            r.full_name || '',
            String(r.display_name || '').trim() || r.full_name || '',
            r.skill_level ? normalizeSkillLevel(r.skill_level) : '',
            r.status === 'approved' ? 'Đã duyệt' : 'Chờ duyệt',
            r.created_at || ''
        ].map(escapeCsvCell).join(','))
    ];
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `danh-sach-dang-ky-vdv-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
}

function isEditingScoreInput() {
    const active = document.activeElement;
    return Boolean(active && active.classList && active.classList.contains('score-num-input'));
}

function collectRosterDraftFromDom() {
    const currentTeams = appState.data?.teams || [];
    const currentPairs = appState.data?.teamPairs || [];
    const config = normalizeConfig(appState.data?.tournament?.config);

    const draftTeams = currentTeams.map((t) => {
        const codeEl = document.querySelector(`[data-team-meta="${t.id}"][data-field="code"]`);
        const nameEl = document.querySelector(`[data-team-meta="${t.id}"][data-field="name"]`);
        const colorEl = document.querySelector(`[data-team-meta="${t.id}"][data-field="color"]`);
        return {
            ...t,
            code: (codeEl?.value ?? t.code).trim() || t.code,
            name: (nameEl?.value ?? t.name).trim() || t.name,
            color: colorEl?.value || t.color
        };
    });

    const draftPairs = [];
    for (const t of draftTeams) {
        for (let lvl = 1; lvl <= config.levelsCount; lvl++) {
            const existing = currentPairs.find((p) => p.team_id === t.id && p.level_index === lvl);
            const lblEl = document.querySelector(`[data-team-id="${t.id}"][data-level="${lvl}"][data-field="pair_label"]`);
            const p1El = document.querySelector(`[data-team-id="${t.id}"][data-level="${lvl}"][data-field="player_1"]`);
            const p2El = document.querySelector(`[data-team-id="${t.id}"][data-level="${lvl}"][data-field="player_2"]`);
            draftPairs.push({
                id: existing?.id || `pair_${t.id}_l${lvl}`,
                team_id: t.id,
                level_index: lvl,
                pair_label: (lblEl?.value ?? existing?.pair_label ?? `${t.code}${lvl}`).trim(),
                player_1: (p1El?.value ?? existing?.player_1 ?? '').trim(),
                player_2: (p2El?.value ?? existing?.player_2 ?? '').trim()
            });
        }
    }
    return { draftTeams, draftPairs };
}

function syncRosterPlayerSelects(changedSelect = null) {
    const selects = Array.from(document.querySelectorAll('#admin-roster-editor .roster-player-select'));
    if (selects.length === 0) return;

    const catalog = buildRegisteredPlayerCatalog(appState.adminState.registrations || []);
    if (changedSelect) {
        const chosenVal = resolveCatalogPlayerValue(catalog, String(changedSelect.value || '').trim());
        const chosenKey = chosenVal.toLowerCase();
        const teamId = changedSelect.dataset.teamId;
        const lvl = changedSelect.dataset.level;
        if (chosenKey) {
            // Block only if same player is selected in both slots of the exact same pair, OR already assigned to a different team
            const samePairConflict = selects.some((sel) => (
                sel !== changedSelect
                && sel.dataset.teamId === teamId
                && sel.dataset.level === lvl
                && resolveCatalogPlayerValue(catalog, String(sel.value || '').trim()).toLowerCase() === chosenKey
            ));
            const diffTeamConflict = selects.some((sel) => (
                sel !== changedSelect
                && sel.dataset.teamId !== teamId
                && resolveCatalogPlayerValue(catalog, String(sel.value || '').trim()).toLowerCase() === chosenKey
            ));
            if (samePairConflict) {
                showToast(`Người chơi "${chosenVal}" đã có trong cặp này rồi!`, true);
                changedSelect.value = '';
            } else if (diffTeamConflict) {
                showToast(`Người chơi "${chosenVal}" đã thuộc đội khác! (Chỉ được đánh nhiều Level trong cùng 1 đội)`, true);
                changedSelect.value = '';
            }
        }
    }

    const chosenKeysAll = new Set();
    for (const sel of selects) {
        const val = resolveCatalogPlayerValue(catalog, String(sel.value || '').trim());
        const key = val.toLowerCase();
        if (key) chosenKeysAll.add(key);

        const selTeamId = sel.dataset.teamId;
        const selLvl = sel.dataset.level;
        const otherAssignedMap = new Map();
        for (const other of selects) {
            if (other === sel) continue;
            const otherKey = resolveCatalogPlayerValue(catalog, String(other.value || '').trim()).toLowerCase();
            if (!otherKey) continue;
            const otherTeamId = other.dataset.teamId;
            const otherLvl = other.dataset.level;
            if (otherTeamId !== selTeamId || (otherTeamId === selTeamId && otherLvl === selLvl)) {
                otherAssignedMap.set(otherKey, '__BLOCKED__');
            } else if (otherAssignedMap.get(otherKey) !== '__BLOCKED__') {
                const lblInput = document.querySelector(`[data-team-id="${otherTeamId}"][data-level="${otherLvl}"][data-field="pair_label"]`);
                const slotLbl = lblInput?.value || `L${otherLvl}`;
                const prev = otherAssignedMap.get(otherKey);
                otherAssignedMap.set(otherKey, prev ? `${prev}, ${slotLbl}` : slotLbl);
            }
        }
        const lvl = Number(selLvl) || 1;
        sel.innerHTML = buildPlayerSelectOptionsHtml(catalog, otherAssignedMap, val, lvl);
        sel.value = val;
    }

    const badge = document.getElementById('roster-pool-badge');
    if (badge) {
        if (catalog.length > 0) {
            const assignedCount = catalog.filter((p) => chosenKeysAll.has(p.key)).length;
            const remaining = Math.max(0, catalog.length - assignedCount);
            badge.textContent = `Chờ xếp: ${remaining}/${catalog.length} người chơi`;
            badge.classList.toggle('is-done', remaining === 0);
        } else {
            badge.textContent = 'Chưa có người chơi ĐK';
            badge.classList.remove('is-done');
        }
    }
}

function showToast(message, isError = false) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `toast ${isError ? 'error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
        el.remove();
    }, 3200);
}

function setSaveStatus(text, isError = false) {
    const el = document.getElementById('admin-save-status');
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? 'var(--crimson)' : 'var(--emerald)';
}

function formatUpdatedTime(iso) {
    if (!iso) return '';
    try {
        const d = new Date(iso);
        return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
        return '';
    }
}

const ICONS = {
    lock: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    refresh: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>',
    sliders: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="2" y1="14" x2="6" y2="14"/><line x1="10" y1="8" x2="14" y2="8"/><line x1="18" y1="16" x2="22" y2="16"/></svg>',
    shieldCheck: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
    tv: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/></svg>',
    share: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>'
};

function formatTwoToneTitle(rawName) {
    const raw = String(rawName || 'Pickleball Team League').trim();
    const legacyMatch = raw.match(/^vacif\s+picklebeer\s+team\s+league\s+(\d{4})$/i);
    if (legacyMatch) {
        return `VaciF PickleBeer ${escapeHtml(legacyMatch[1])} <span>Team League</span>`;
    }
    if (raw.includes('\n')) {
        const [line1, ...rest] = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        if (rest.length > 0) {
            return `${escapeHtml(line1)} <span>${escapeHtml(rest.join(' '))}</span>`;
        }
    }
    const safe = escapeHtml(raw);
    const parts = safe.trim().split(/\s+/);
    if (parts.length <= 2) return safe;
    const splitAt = Math.max(1, parts.length - 2);
    return `${parts.slice(0, splitAt).join(' ')} <span>${parts.slice(splitAt).join(' ')}</span>`;
}

function renderModeBanner() {
    const footerSync = document.getElementById('footer-sync-text');
    if (footerSync && appState.data) {
        const updated = formatUpdatedTime(appState.data.tournament?.updated_at);
        footerSync.textContent = store.mode === 'supabase'
            ? `Cloud Realtime • Cập nhật lúc ${updated}`
            : `Local Demo Mode • Cập nhật lúc ${updated}`;
    }
}

function renderHeroAndNav() {
    const navEl = document.getElementById('nav-root');
    const heroEl = document.getElementById('hero-root');

    if (isRegisterPageMode()) {
        if (navEl) {
            navEl.innerHTML = '';
            navEl.classList.add('hidden');
        }
        if (heroEl) {
            heroEl.innerHTML = '';
            heroEl.classList.add('hidden');
        }
        return;
    }

    if (navEl) navEl.classList.remove('hidden');

    const state = appState.data;
    if (!state) return;

    const config = normalizeConfig(state.tournament?.config);
    const liveMatchesCount = (state.teamMatches || []).filter((tm) => {
        const ev = evaluateTeamMatch(tm, state.subMatches, config);
        return ev.effectiveStatus === 'live';
    }).length;
    const completedCount = (state.teamMatches || []).filter((tm) => {
        const ev = evaluateTeamMatch(tm, state.subMatches, config);
        return ev.effectiveStatus === 'completed';
    }).length;

    if (navEl) {
        const tab = appState.activeTab;
        const adminTabHtml = appState.isAdmin
            ? `<button type="button" class="nav-tab admin-tab ${tab === 'admin' ? 'active' : ''}" data-action="switch-tab" data-tab="admin">${ICONS.sliders} Quản trị</button>`
            : '';

        const adminButton = appState.isAdmin
            ? `<button type="button" class="smallbtn solid" data-action="go-admin">${ICONS.shieldCheck} Admin</button>`
            : `<button type="button" class="smallbtn" data-action="open-login">${ICONS.lock} Quản trị</button>`;

        navEl.innerHTML = `
            <div class="nav-topbar">
                <div class="wrap nav-bar-inner">
                    <button type="button" class="brand-btn" data-action="switch-tab" data-tab="standings">
                        VACIF <span>PICKLEBEER</span>
                    </button>

                    <div class="header-actions">
                        <button type="button" class="smallbtn icon-only" data-action="toggle-tv-mode" title="Chế độ Màn hình TV Sân" aria-label="Chế độ TV">${ICONS.tv}</button>
                        <button type="button" class="smallbtn icon-only" data-action="share-link" title="Sao chép link chia sẻ giải" aria-label="Chia sẻ link">${ICONS.share}</button>
                        <button type="button" class="smallbtn icon-only" data-action="refresh-data" title="Làm mới dữ liệu" aria-label="Làm mới dữ liệu">${ICONS.refresh}</button>
                        ${adminButton}
                    </div>
                </div>
            </div>
            <div class="nav-subbar">
                <div class="wrap nav-subbar-inner">
                    <nav class="nav-links" role="tablist" aria-label="Điều hướng">
                        <button type="button" class="nav-tab ${tab === 'standings' ? 'active' : ''}" data-action="switch-tab" data-tab="standings">
                            Tổng Quan
                        </button>
                        <button type="button" class="nav-tab ${tab === 'matches' ? 'active' : ''}" data-action="switch-tab" data-tab="matches">
                            Lịch Thi Đấu
                            ${liveMatchesCount > 0 ? `<span class="nav-count live">${liveMatchesCount}</span>` : `<span class="nav-count">${(state.teamMatches || []).length}</span>`}
                        </button>
                        <button type="button" class="nav-tab ${tab === 'teams' ? 'active' : ''}" data-action="switch-tab" data-tab="teams">
                            Đội Hình
                        </button>
                        <button type="button" class="nav-tab ${tab === 'rules' ? 'active' : ''}" data-action="switch-tab" data-tab="rules">
                            Thể Thức
                        </button>
                        <button type="button" class="nav-tab ${tab === 'history' ? 'active' : ''}" data-action="switch-tab" data-tab="history">
                            Lịch Sử Tour
                        </button>
                        ${adminTabHtml}
                    </nav>
                </div>
            </div>
        `;
        syncMobileHeaderHeight();
    }

    const heroElAfter = document.getElementById('hero-root');
    if (heroElAfter) {
        if (appState.tvMode || appState.activeTab !== 'standings') {
            heroElAfter.classList.add('hidden');
            heroElAfter.innerHTML = '';
            return;
        }

        heroElAfter.classList.remove('hidden');

        const statusBadge = state.tournament.status === 'live'
            ? `<span class="pill-status pill-live"><span class="pulse-dot"></span>Đang diễn ra</span>`
            : (state.tournament.status === 'completed'
                ? `<span class="pill-status pill-completed">Đã kết thúc</span>`
                : `<span class="pill-status pill-upcoming">Sắp diễn ra</span>`);

        const syncPill = store.mode === 'supabase'
            ? `<span class="pill-status pill-sync-btn"><span class="pulse-dot green"></span>Realtime</span>`
            : `<button type="button" class="pill-status pill-sync-btn" data-action="open-setup-help" title="Hướng dẫn kết nối Supabase Online"><span class="pulse-dot amber"></span>Local Demo · Online</button>`;

        const teamsCount = (state.teams || []).length;
        const pairsCount = (state.teamPairs || []).length;
        const allStandings = calculateStandings(state.teams, state.teamMatches, state.subMatches, config);

        const topFour = allStandings.slice(0, 4);
        const extraStandings = allStandings.slice(4);
        // Classic podium visual order: #2 (left) - #1 (highest) - #3 (right) - #4 (far right)
        const podiumOrderIdx = topFour.length >= 4
            ? [1, 0, 2, 3]
            : (topFour.length === 3 ? [1, 0, 2] : topFour.map((_, i) => i));

        const podiumStageHtml = topFour.length > 0
            ? `
                <div class="podium-stage count-${topFour.length}">
                    ${podiumOrderIdx.map((idx) => {
                const row = topFour[idx];
                if (!row) return '';
                const diffStr = row.pointDiff > 0 ? `+${row.pointDiff}` : String(row.pointDiff);
                const rankNum = row.rank;
                const medalEmoji = rankNum === 1 ? '👑' : '';
                return `
                            <div class="podium-col rank-${rankNum} is-clickable" role="button" tabindex="0" data-action="view-team" data-team-id="${escapeHtml(row.team.id)}" title="${escapeHtml(row.team.name)} — ${row.leaguePoints}đ (${row.teamMatchWins}W) · ${row.subMatchWins} trận (${diffStr})">
                                <div class="podium-top-info">
                                    ${medalEmoji ? `<span class="podium-crown" aria-hidden="true">${medalEmoji}</span>` : ''}
                                    <span class="team-code-dot podium-team-dot" style="background:${escapeHtml(row.team.color)}">${escapeHtml(row.team.code)}</span>
                                    <span class="podium-team-name">${escapeHtml(row.team.name)}</span>
                                    <span class="podium-team-pts tabular">${row.leaguePoints}đ · ${row.teamMatchWins}W</span>
                                </div>
                                <div class="podium-block rank-${rankNum}">
                                    <span class="podium-rank-big tabular">${rankNum}</span>
                                    <span class="podium-block-sub tabular">${row.subMatchWins} trận (${diffStr})</span>
                                </div>
                            </div>
                        `;
            }).join('')}
                </div>
            `
            : '<div class="section-sub" style="padding:16px 0;text-align:center;">Chưa có dữ liệu xếp hạng.</div>';

        const extraRowsHtml = extraStandings.length > 0
            ? `<div class="podium-extra-list">${extraStandings.map((row) => {
                const diffStr = row.pointDiff > 0 ? `+${row.pointDiff}` : String(row.pointDiff);
                return `
                    <div class="pulse-podium-row is-clickable" role="button" tabindex="0" data-action="view-team" data-team-id="${escapeHtml(row.team.id)}">
                        <div class="pulse-podium-left">
                            <span class="pulse-rank-num">#${row.rank}</span>
                            <span class="team-code-dot sm" style="background:${escapeHtml(row.team.color)}">${escapeHtml(row.team.code)}</span>
                            <span class="pulse-team-name">${escapeHtml(row.team.name)}</span>
                        </div>
                        <span class="pulse-team-stat tabular">${row.leaguePoints}đ (${row.teamMatchWins}W) · ${row.subMatchWins} trận (${diffStr})</span>
                    </div>
                `;
            }).join('')}</div>`
            : '';

        const podiumRowsHtml = `${podiumStageHtml}${extraRowsHtml}`;

        heroElAfter.innerHTML = `
            <div class="wrap">
                <div class="hero-grid">
                    <div class="hero-intro">
                        <div class="hero-event-top">
                            <span class="hero-club-label">VACIF · PICKLEBEER TEAM LEAGUE</span>
                            <div class="hero-status-group">
                                ${statusBadge}
                                ${syncPill}
                            </div>
                        </div>
                        <h1 class="hero-h1">${formatTwoToneTitle(state.tournament.name)}</h1>
                        <p class="hero-desc">${escapeHtml(state.tournament.subtitle)}</p>
                        <div class="hero-cta-row">
                            <button type="button" class="button" data-action="switch-tab" data-tab="matches">Lịch thi đấu</button>
                            <button type="button" class="button secondary" data-action="switch-tab" data-tab="teams">Đội hình</button>
                        </div>
                    </div>

                    <div class="hero-pulse-card">
                        <div class="pulse-card-head">
                            <span>Tổng quan giải đấu</span>
                        </div>

                        <div class="pulse-podium-list">
                            ${podiumRowsHtml || '<div class="section-sub" style="padding:12px 0;">Chưa có dữ liệu xếp hạng.</div>'}
                        </div>
                    </div>
                </div>
            </div>
        `;
    }
}

function renderMainContent() {
    const mainEl = document.getElementById('main-root');
    if (!mainEl) return;

    mainEl.classList.remove('hidden');
    document.body.classList.toggle('tv-mode', appState.tvMode);

    if (appState.loading) {
        mainEl.innerHTML = `<div class="card card-pad" style="text-align:center;padding:48px;">Đang tải dữ liệu giải đấu...</div>`;
        return;
    }

    if (appState.error) {
        mainEl.innerHTML = `<div class="alert alert-error">${escapeHtml(appState.error)}</div>`;
        return;
    }

    if (isRegisterPageMode()) {
        document.body.classList.remove('tv-mode');
        mainEl.innerHTML = renderRegisterPage(appState.data?.tournament, appState.registerState);
        return;
    }

    const state = appState.data;
    if (!state) return;

    if (state.isUninitialized && appState.activeTab !== 'admin') {
        mainEl.innerHTML = `
            <div class="card card-pad" style="text-align:center;padding:48px;">
                <h2 style="margin-top:0;">Giải đấu đang được BTC khởi tạo</h2>
                <p class="section-sub">Nếu bạn là Quản trị viên, vui lòng bấm nút <strong>Quản trị</strong> ở góc trên bên phải để đăng nhập và tạo giải đấu.</p>
            </div>
        `;
        return;
    }

    if (appState.tvMode) {
        const existingTvCourtShell = mainEl.querySelector('.tv-court-shell');
        if (appState.tvCourtId && existingTvCourtShell && existingTvCourtShell.dataset.tvCourt === normalizeCourtCode(appState.tvCourtId)) {
            const scoreHost = document.getElementById('tv-court-scoreboard');
            if (scoreHost) {
                scoreHost.innerHTML = renderTvCourtScoreboardHtml(appState.tvCourtId, state);
            }
            syncTvCourtVideoConnection();
            return;
        }
        const existingTvMultiShell = mainEl.querySelector('.tv-multi-shell');
        if (!appState.tvCourtId && existingTvMultiShell) {
            const renderedCodes = Array.from(existingTvMultiShell.querySelectorAll('[data-tv-multi-court]'))
                .map((el) => el.getAttribute('data-tv-multi-court'))
                .filter(Boolean)
                .sort()
                .join(',');
            const nextCodes = Array.from(new Set([
                ...(state.matchStreams || [])
                    .filter((s) => ['created', 'connecting', 'live', 'interrupted'].includes(s.status))
                    .map((s) => normalizeCourtCode(s.court_id) || '01'),
                ...(state.subMatches || [])
                    .filter((sm) => sm.status === 'live')
                    .map((sm) => {
                        const tm = (state.teamMatches || []).find((m) => m.id === sm.team_match_id);
                        return normalizeCourtCode(sm.format_override?.court || tm?.court) || '01';
                    })
            ])).sort().join(',');

            if (renderedCodes === nextCodes) {
                syncMultiTvCourtConnections();
                return;
            }
        }
        mainEl.innerHTML = renderTvModeView(state, { tvCourtId: appState.tvCourtId });
        syncTvCourtVideoConnection();
        syncMultiTvCourtConnections();
        ensureTvCourtPolling();
        return;
    }
    if (tvCourtPollTimer) {
        clearInterval(tvCourtPollTimer);
        tvCourtPollTimer = null;
    }
    if (liveTvViewer.currentStreamId) {
        liveTvViewer.disconnect();
    }
    syncMultiTvCourtConnections();

    if (appState.activeTab === 'admin' && appState.isAdmin) {
        // Keep active camera preview/stream element untouched during background realtime refreshes
        const existingPreview = document.getElementById('live-camera-preview');
        if (appState.adminState.subtab === 'live' && appState.adminState.liveController?.open && existingPreview && livePublisher.mediaStream) {
            return;
        }
        mainEl.innerHTML = renderAdminTab(state, appState.adminState, store.mode);
        return;
    }

    const displayState = (appState.viewingArchive && appState.activeTab !== 'admin')
        ? appState.viewingArchive.snapshot
        : state;
    const effectiveAdmin = appState.viewingArchive ? false : appState.isAdmin;
    const archiveBannerHtml = (appState.viewingArchive && appState.activeTab !== 'admin')
        ? renderArchiveBanner(appState.viewingArchive)
        : '';

    const liveBanner = appState.activeTab === 'standings'
        ? renderLiveSpotlight(displayState, effectiveAdmin, true)
        : '';

    let tabHtml = '';
    if (appState.activeTab === 'standings') {
        tabHtml = renderStandingsTab(displayState, effectiveAdmin, appState.sessionMaskSeed, { includePlayoff: false });
    }
    else if (appState.activeTab === 'matches') tabHtml = renderMatchesTab(displayState, appState.filters, effectiveAdmin);
    else if (appState.activeTab === 'teams') tabHtml = renderTeamsTab(displayState, appState.teamsQuery);
    else if (appState.activeTab === 'rules') tabHtml = renderRulesTab(displayState);
    else if (appState.activeTab === 'history') tabHtml = renderHistoryTab(appState.adminState.archives, { isAdmin: appState.isAdmin });

    const contentHtml = `${archiveBannerHtml}${liveBanner}${tabHtml}`;
    mainEl.classList.toggle('hidden', !contentHtml.trim());
    mainEl.innerHTML = contentHtml;
}

function renderModal() {
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;

    if (!appState.modal) {
        modalRoot.innerHTML = '';
        return;
    }

    if (appState.modal.type === 'login') {
        modalRoot.innerHTML = renderAdminLoginModal(store.mode, appState.modal.error || '');
        const pwInput = document.getElementById('admin-login-password');
        if (pwInput && typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover)').matches) {
            pwInput.focus();
        }
        return;
    }

    if (appState.modal.type === 'live-camera') {
        const existingOverlay = document.getElementById('live-camera-overlay');
        if (existingOverlay && document.getElementById('live-camera-preview')) {
            const hud = document.getElementById('live-hud-scoreboard');
            if (hud) hud.innerHTML = renderLiveHudScoreboardHtml(appState.data, appState.adminState.liveController);
            return;
        }
        modalRoot.innerHTML = renderLiveCameraOverlay(appState.data, appState.adminState);
        return;
    }

    const displayState = (appState.viewingArchive && appState.activeTab !== 'admin')
        ? appState.viewingArchive.snapshot
        : appState.data;
    const effectiveAdmin = appState.viewingArchive ? false : appState.isAdmin;

    if (appState.modal.type === 'team') {
        modalRoot.innerHTML = renderTeamDetailModal(appState.modal.teamId, displayState);
        return;
    }

    if (appState.modal.type === 'match-detail') {
        modalRoot.innerHTML = renderTeamMatchDetailModal(appState.modal.matchId, displayState, effectiveAdmin);
        return;
    }

    if (appState.modal.type === 'set-history') {
        modalRoot.innerHTML = renderSubMatchHistoryModal(appState.modal.subId, displayState, { ...appState.modal, isAdmin: effectiveAdmin });
        return;
    }

    if (appState.modal.type === 'edit-registration') {
        const reg = (appState.adminState.registrations || []).find((r) => r.id === appState.modal.regId);
        modalRoot.innerHTML = renderEditRegistrationModal(reg);
        const nameInput = document.getElementById('edit-reg-fullname');
        if (nameInput) nameInput.focus();
        return;
    }

    if (appState.modal.type === 'confirm') {
        const m = appState.modal;
        modalRoot.innerHTML = `
            <div class="modal-backdrop" data-action="confirm-cancel">
                <div class="modal-card confirm-modal-card" role="alertdialog" aria-modal="true" aria-labelledby="confirm-modal-title">
                    <div class="confirm-modal-body">
                        <div class="confirm-modal-icon ${m.danger ? 'is-danger' : 'is-warn'}">${m.danger ? '!' : '?'}</div>
                        <h3 id="confirm-modal-title" class="confirm-modal-title">${escapeHtml(m.title)}</h3>
                        <p class="confirm-modal-msg">${escapeHtml(m.message)}</p>
                        <div class="confirm-modal-actions">
                            <button type="button" class="btn btn-secondary confirm-btn" data-action="confirm-cancel">${escapeHtml(m.cancelLabel)}</button>
                            <button type="button" class="btn ${m.danger ? 'btn-danger-solid' : 'btn-primary'} confirm-btn" data-action="confirm-ok">${escapeHtml(m.confirmLabel)}</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
        return;
    }

    if (appState.modal.type === 'setup-help') {
        modalRoot.innerHTML = `
            <div class="modal-backdrop" data-action="close-modal">
                <div class="modal-card wide">
                    <div class="modal-header">
                        <h3 class="modal-title">Hướng dẫn kết nối Supabase (Miễn phí • Realtime • 3 phút)</h3>
                        <button type="button" class="modal-close" data-action="close-modal" aria-label="Đóng">✕</button>
                    </div>
                    <div class="modal-body">
                        <ol style="padding-left:20px;line-height:1.7;">
                            <li>Tạo project miễn phí tại <strong>supabase.com</strong>.</li>
                            <li>Mở <strong>SQL Editor</strong> và chạy toàn bộ nội dung file <code>supabase/schema.sql</code>.</li>
                            <li>Vào <strong>Authentication → Users → Add user</strong>, tạo 1 tài khoản duy nhất (Email + Mật khẩu của riêng bạn) và tắt <em>Allow new users to sign up</em> trong Auth Settings.</li>
                            <li>Chạy câu SQL ở cuối file <code>schema.sql</code> để thêm UID của bạn vào bảng <code>public.admin_users</code>.</li>
                            <li>Copy <strong>Project URL</strong> và <strong>anon public key</strong> dán vào <code>js/config.js</code>, rồi deploy thư mục <code>PickleballLeague</code> lên Vercel / Netlify / GitHub Pages.</li>
                        </ol>
                        <div class="alert alert-info" style="margin-bottom:0;">
                            Sau khi kết nối, người xem bên ngoài chỉ cần mở link để xem tỉ số nhảy live, còn chỉ duy nhất bạn đăng nhập được quyền sửa đội, số đội và tỉ số!
                        </div>
                    </div>
                </div>
            </div>
        `;
    }
}

function renderAll() {
    if (!appState.isAdmin && appState.activeTab === 'admin') {
        appState.activeTab = 'standings';
        syncUrlHashWithTab(true);
    } else {
        syncUrlHashWithTab(false);
    }
    renderModeBanner();
    renderHeroAndNav();
    renderMainContent();
    renderModal();
}

function queueSubMatchSave(subId) {
    if (pendingSubSaves.has(subId)) {
        clearTimeout(pendingSubSaves.get(subId));
    }
    setSaveStatus('Đang lưu...');

    const timer = setTimeout(async () => {
        pendingSubSaves.delete(subId);
        const sm = (appState.data?.subMatches || []).find((x) => x.id === subId);
        if (!sm) return;

        const prevPromise = activeSavePromises.get(subId) || Promise.resolve();
        const nextPromise = prevPromise.then(async () => {
            try {
                await store.updateSubMatch(subId, {
                    sets: sm.sets,
                    status: sm.status,
                    winner_override: sm.winner_override ?? null,
                    format_override: sm.format_override ?? null
                });
                setSaveStatus('Đã lưu ✓');
            } catch (err) {
                setSaveStatus('Lỗi lưu!', true);
                showToast(err.message || 'Không thể lưu tỉ số.', true);
            }
        });
        activeSavePromises.set(subId, nextPromise);
    }, 220);

    pendingSubSaves.set(subId, timer);
}

function clearSubMatchQueueState(sm) {
    if (!sm?.format_override || typeof sm.format_override !== 'object') return;
    if (!('queueState' in sm.format_override)) return;
    const nextOverride = { ...sm.format_override };
    delete nextOverride.queueState;
    sm.format_override = Object.keys(nextOverride).length > 0 ? nextOverride : null;
}

const MAX_LIVE_SUBMATCHES = 4;

function canActivateLiveSubMatch(subId) {
    const liveCount = (appState.data?.subMatches || []).filter(
        (s) => s.status === 'live' && s.id !== subId
    ).length;
    if (liveCount >= MAX_LIVE_SUBMATCHES) {
        showToast(`Tối đa chỉ được ${MAX_LIVE_SUBMATCHES} sân đang đấu (LIVE) cùng lúc! Hãy kết thúc một trận đang đấu trước.`, true);
        return false;
    }
    return true;
}

async function applySubMatchQueueStatus(subId, nextStatus) {
    const sm = appState.data?.subMatches.find((x) => x.id === subId);
    if (!sm) return;
    if (nextStatus === 'live' && !canActivateLiveSubMatch(subId)) return;

    const nextOverride = (sm.format_override && typeof sm.format_override === 'object')
        ? { ...sm.format_override }
        : {};
    let dbStatus = nextStatus;
    const nowIso = new Date().toISOString();
    if (nextStatus === 'ready') {
        dbStatus = 'upcoming';
        nextOverride.queueState = 'ready';
    } else {
        delete nextOverride.queueState;
    }
    if (nextStatus === 'live' && !nextOverride.startedAt) {
        nextOverride.startedAt = nowIso;
    }
    if (nextStatus === 'completed') {
        if (!nextOverride.startedAt) nextOverride.startedAt = nowIso;
        if (!nextOverride.completedAt) nextOverride.completedAt = nowIso;
    }
    if (nextStatus === 'live' || nextStatus === 'completed') {
        const parentTm = (appState.data.teamMatches || []).find((m) => m.id === sm.team_match_id) || null;
        const frozen = snapshotSubMatchLineup({ ...sm, format_override: nextOverride }, appState.data.teamPairs || [], parentTm);
        if (frozen) Object.assign(nextOverride, frozen);
        if (appState.adminState.lineupEditSubs) {
            appState.adminState.lineupEditSubs[subId] = false;
        }
    }
    if (nextStatus === 'upcoming') {
        delete nextOverride.startedAt;
        delete nextOverride.completedAt;
        delete nextOverride.lineupLocked;
    }
    const cleanOverride = Object.keys(nextOverride).length > 0 ? nextOverride : null;
    sm.status = dbStatus;
    sm.format_override = cleanOverride;

    try {
        setSaveStatus('Đang lưu...');
        appState.data = await store.updateSubMatch(subId, {
            status: dbStatus,
            format_override: cleanOverride
        });
        if (nextStatus === 'live') {
            const parentTm = (appState.data.teamMatches || []).find((m) => m.id === sm.team_match_id);
            if (parentTm && parentTm.status === 'upcoming') {
                parentTm.status = 'live';
                appState.data = await store.updateTeamMatch(parentTm.id, { status: 'live' });
            }
        }
        setSaveStatus('Đã lưu ✓');
        const labelMap = {
            upcoming: 'Chưa đấu (ẩn khỏi Live)',
            ready: 'Sắp đấu (hiện mờ trên Live)',
            live: 'Đang đấu (LIVE)',
            completed: 'Đã xong'
        };
        showToast(`Đã chuyển cặp đấu sang: ${labelMap[nextStatus] || nextStatus}.`);
        renderAll();
    } catch (err) {
        setSaveStatus('Lỗi lưu!', true);
        showToast(err.message, true);
    }
}

async function persistSubMatchOrders(orderedSubs, toastMsg) {
    if (!appState.isAdmin || !appState.data || orderedSubs.length === 0) return;
    try {
        setSaveStatus('Đang lưu...');
        const updates = orderedSubs.map((sm, idx) => {
            const nextOverride = (sm.format_override && typeof sm.format_override === 'object')
                ? { ...sm.format_override, displayOrder: idx + 1 }
                : { displayOrder: idx + 1 };
            sm.format_override = nextOverride;
            return { id: sm.id, format_override: nextOverride };
        });
        for (const item of updates) {
            appState.data = await store.updateSubMatch(item.id, { format_override: item.format_override });
        }
        setSaveStatus('Đã lưu ✓');
        showToast(toastMsg);
        renderAll();
    } catch (err) {
        setSaveStatus('Lỗi lưu!', true);
        showToast(err.message, true);
    }
}

async function updateSubMatchOverrideFields(subId, fieldsPatch, toastMsg = '') {
    if (!appState.isAdmin || !appState.data) return;
    const sm = appState.data.subMatches.find((x) => x.id === subId);
    if (!sm) return;

    const nextOverride = (sm.format_override && typeof sm.format_override === 'object')
        ? { ...sm.format_override }
        : {};
    for (const [key, rawVal] of Object.entries(fieldsPatch)) {
        const cleaned = typeof rawVal === 'string' ? rawVal.trim() : rawVal;
        if (!cleaned) delete nextOverride[key];
        else nextOverride[key] = cleaned;
    }
    const cleanOverride = Object.keys(nextOverride).length > 0 ? nextOverride : null;
    sm.format_override = cleanOverride;

    try {
        setSaveStatus('Đang lưu...');
        appState.data = await store.updateSubMatch(subId, { format_override: cleanOverride });
        setSaveStatus('Đã lưu ✓');
        if (toastMsg) showToast(toastMsg);
        renderAll();
    } catch (err) {
        setSaveStatus('Lỗi lưu!', true);
        showToast(err.message, true);
    }
}

function syncSubMatchLifecycle(sm) {
    const sets = Array.isArray(sm.sets) ? sm.sets : [];
    const config = normalizeConfig(appState.data?.tournament?.config);
    const ev = evaluateSubMatch({ ...sm, status: 'live' }, config);
    const hasAnyScore = sets.some((s) => (Number(s.a) || 0) > 0 || (Number(s.b) || 0) > 0);
    const nowIso = new Date().toISOString();
    const nextOv = (sm.format_override && typeof sm.format_override === 'object')
        ? { ...sm.format_override }
        : {};

    const parentTm = (appState.data?.teamMatches || []).find((m) => m.id === sm.team_match_id) || null;
    if (hasAnyScore) {
        if (!nextOv.startedAt) {
            nextOv.startedAt = nowIso;
        }
        nextOv.lastScoredAt = nowIso;
        const frozen = snapshotSubMatchLineup({ ...sm, format_override: nextOv }, appState.data?.teamPairs || [], parentTm);
        if (frozen) Object.assign(nextOv, frozen);
        if (appState.adminState.lineupEditSubs) {
            appState.adminState.lineupEditSubs[sm.id] = false;
        }
    }
    if (ev.winner) {
        sm.status = 'completed';
        if (!nextOv.completedAt) {
            nextOv.completedAt = nowIso;
        }
    } else if (hasAnyScore) {
        sm.status = 'live';
        delete nextOv.completedAt;
    } else {
        sm.status = 'upcoming';
        delete nextOv.startedAt;
        delete nextOv.lastScoredAt;
        delete nextOv.completedAt;
        delete nextOv.lineupLocked;
    }
    delete nextOv.queueState;
    sm.format_override = Object.keys(nextOv).length > 0 ? nextOv : null;

    if (hasAnyScore && parentTm && parentTm.status === 'upcoming') {
        parentTm.status = 'live';
        store.updateTeamMatch(parentTm.id, { status: 'live' }).catch(() => { });
    }
}

function getSubMatchPairObjects(sm) {
    const pairs = appState.data?.teamPairs || [];
    const tm = (appState.data?.teamMatches || []).find((m) => m.id === sm?.team_match_id);
    const subLvl = Number(sm?.level_index) || 1;
    const basePairA = (tm ? pairs.find((p) => p.team_id === tm.team_a_id && Number(p.level_index) === subLvl) : null)
        || (sm?.pair_a_id ? pairs.find((p) => p.id === sm.pair_a_id) || null : null);
    const basePairB = (tm ? pairs.find((p) => p.team_id === tm.team_b_id && Number(p.level_index) === subLvl) : null)
        || (sm?.pair_b_id ? pairs.find((p) => p.id === sm.pair_b_id) || null : null);
    return {
        pairA: resolveSubMatchPairPlayers(sm, basePairA, 'a'),
        pairB: resolveSubMatchPairPlayers(sm, basePairB, 'b')
    };
}

function getSetRallyState(subId, setIdx, pairA, pairB) {
    const key = `${subId}:${setIdx}`;
    return normalizeRallyState(appState.adminState.rallyBySet?.[key], pairA, pairB);
}

function setSetRallyState(subId, setIdx, nextRally) {
    if (!appState.adminState.rallyBySet) appState.adminState.rallyBySet = {};
    appState.adminState.rallyBySet[`${subId}:${setIdx}`] = nextRally;
}

function cloneStatRow(row) {
    return {
        a1: { points: Number(row?.a1?.points) || 0, errors: Number(row?.a1?.errors) || 0 },
        a2: { points: Number(row?.a2?.points) || 0, errors: Number(row?.a2?.errors) || 0 },
        b1: { points: Number(row?.b1?.points) || 0, errors: Number(row?.b1?.errors) || 0 },
        b2: { points: Number(row?.b2?.points) || 0, errors: Number(row?.b2?.errors) || 0 }
    };
}

function pushRallyUndoSnapshot(subId, setIdx, statsRow, setsRow, rallyState, rallyLogsArr = []) {
    if (!appState.adminState.rallyUndoBySet) appState.adminState.rallyUndoBySet = {};
    const key = `${subId}:${setIdx}`;
    const stack = Array.isArray(appState.adminState.rallyUndoBySet[key])
        ? appState.adminState.rallyUndoBySet[key]
        : [];
    stack.push({
        statRow: cloneStatRow(statsRow),
        setScore: { a: Number(setsRow?.a) || 0, b: Number(setsRow?.b) || 0 },
        rally: { ...rallyState },
        prevLogs: Array.isArray(rallyLogsArr) ? [...rallyLogsArr] : [],
        courtFlipped: Boolean(appState.adminState.courtFlippedBySet?.[key])
    });
    if (stack.length > 50) stack.shift();
    appState.adminState.rallyUndoBySet[key] = stack;
}

function commitSetStatsAndScore(sm, setIdx, setStats, sets, setRallyLogs = null) {
    const nextOverride = (sm.format_override && typeof sm.format_override === 'object')
        ? { ...sm.format_override }
        : {};
    nextOverride.setPlayerStats = setStats;
    if (Array.isArray(setRallyLogs)) {
        nextOverride.setRallyLogs = setRallyLogs;
    }
    sm.format_override = nextOverride;
    sm.sets = sets;
    syncSubMatchLifecycle(sm);
    queueSubMatchSave(sm.id);
    renderAll();
}

function updateBasicSetScore(subId, setIdx, side, nextRawScore) {
    if (!appState.isAdmin || !appState.data) return;
    const sm = appState.data.subMatches.find((x) => x.id === subId);
    if (!sm) return;
    const sets = Array.isArray(sm.sets) ? sm.sets.map((s) => ({ a: Number(s.a) || 0, b: Number(s.b) || 0 })) : [{ a: 0, b: 0 }];
    if (!sets[setIdx]) return;

    const config = normalizeConfig(appState.data.tournament?.config);
    const maxCap = Math.max(1, Number(config.pointCap) || 15);
    const sideKey = side === 'b' ? 'b' : 'a';
    const prevMax = Math.max(sets[setIdx].a, sets[setIdx].b);
    const clamped = Math.max(0, Math.min(maxCap, Math.floor(Number(nextRawScore) || 0)));
    sets[setIdx][sideKey] = clamped;
    const nextMax = Math.max(sets[setIdx].a, sets[setIdx].b);

    const switchPt = Math.max(0, Number(config.switchCourtAtPoint) || 0);
    if (switchPt > 0 && prevMax < switchPt && nextMax >= switchPt) {
        showToast(`🔄 Một bên đã đạt ${switchPt} điểm — Đổi sân!`);
    }

    sm.sets = sets;
    syncSubMatchLifecycle(sm);
    queueSubMatchSave(sm.id);
    renderAll();
}

function applyRallyOutcome(subId, setIdx, outcome) {
    if (!appState.isAdmin || !appState.data) return;
    const sm = appState.data.subMatches.find((x) => x.id === subId);
    if (!sm) return;

    const sets = Array.isArray(sm.sets) ? sm.sets.map((s) => ({ a: Number(s.a) || 0, b: Number(s.b) || 0 })) : [{ a: 0, b: 0 }];
    if (!sets[setIdx]) return;

    const { pairA, pairB } = getSubMatchPairObjects(sm);
    const rally = getSetRallyState(subId, setIdx, pairA, pairB);
    const setStats = normalizeSetPlayerStats(sm.format_override?.setPlayerStats, sets.length);
    const setRallyLogs = normalizeSetRallyLogs(sm.format_override?.setRallyLogs, sets.length);
    const result = applyRallyOutcomeToSet(setStats[setIdx], sets[setIdx], rally, outcome, pairA, pairB);
    if (!result) return;

    pushRallyUndoSnapshot(subId, setIdx, setStats[setIdx], sets[setIdx], rally, setRallyLogs[setIdx]);

    const logEntry = createRallyLogEntry({
        seq: setRallyLogs[setIdx].length + 1,
        rallyBefore: rally,
        outcome,
        result,
        scoreBefore: sets[setIdx],
        pairA,
        pairB,
        timestamp: new Date().toISOString()
    });
    if (logEntry) {
        setRallyLogs[setIdx] = [...setRallyLogs[setIdx], logEntry];
    }

    const prevMax = Math.max(Number(sets[setIdx]?.a) || 0, Number(sets[setIdx]?.b) || 0);
    const nextMax = Math.max(Number(result.setScore?.a) || 0, Number(result.setScore?.b) || 0);
    const config = normalizeConfig(appState.data.tournament?.config);
    const switchPt = Math.max(0, Number(config.switchCourtAtPoint) || 0);
    if (switchPt > 0 && prevMax < switchPt && nextMax >= switchPt) {
        const key = `${subId}:${setIdx}`;
        if (!appState.adminState.courtFlippedBySet) appState.adminState.courtFlippedBySet = {};
        appState.adminState.courtFlippedBySet[key] = !appState.adminState.courtFlippedBySet[key];
        showToast(`🔄 Một bên đã đạt ${switchPt} điểm — Đã tự động đổi sân!`);
    }

    setStats[setIdx] = result.statRow;
    sets[setIdx] = result.setScore;
    setSetRallyState(subId, setIdx, result.rally);
    commitSetStatsAndScore(sm, setIdx, setStats, sets, setRallyLogs);
}

function resetSetStats(subId, setIdx) {
    if (!appState.isAdmin || !appState.data) return;
    const sm = appState.data.subMatches.find((x) => x.id === subId);
    if (!sm) return;

    const sets = Array.isArray(sm.sets) ? sm.sets.map((s) => ({ a: Number(s.a) || 0, b: Number(s.b) || 0 })) : [{ a: 0, b: 0 }];
    if (!sets[setIdx]) return;

    const { pairA, pairB } = getSubMatchPairObjects(sm);
    const rally = getSetRallyState(subId, setIdx, pairA, pairB);
    const setStats = normalizeSetPlayerStats(sm.format_override?.setPlayerStats, sets.length);
    const setRallyLogs = normalizeSetRallyLogs(sm.format_override?.setRallyLogs, sets.length);

    pushRallyUndoSnapshot(subId, setIdx, setStats[setIdx], sets[setIdx], rally, setRallyLogs[setIdx]);

    setStats[setIdx] = {
        a1: { points: 0, errors: 0 },
        a2: { points: 0, errors: 0 },
        b1: { points: 0, errors: 0 },
        b2: { points: 0, errors: 0 }
    };
    setRallyLogs[setIdx] = [];
    sets[setIdx] = { a: 0, b: 0 };
    if (appState.adminState.expandedSets) {
        appState.adminState.expandedSets[`${subId}:${setIdx}`] = true;
    }
    if (appState.adminState.courtFlippedBySet) {
        appState.adminState.courtFlippedBySet[`${subId}:${setIdx}`] = false;
    }
    setSetRallyState(subId, setIdx, normalizeRallyState(null, pairA, pairB));
    commitSetStatsAndScore(sm, setIdx, setStats, sets, setRallyLogs);
}

function undoLastRallyOutcome(subId, setIdx) {
    if (!appState.isAdmin || !appState.data) return;
    const sm = appState.data.subMatches.find((x) => x.id === subId);
    if (!sm) return;

    const key = `${subId}:${setIdx}`;
    const stack = appState.adminState.rallyUndoBySet?.[key];
    if (!Array.isArray(stack) || stack.length === 0) return;

    const sets = Array.isArray(sm.sets) ? sm.sets.map((s) => ({ a: Number(s.a) || 0, b: Number(s.b) || 0 })) : [{ a: 0, b: 0 }];
    if (!sets[setIdx]) return;

    const snap = stack.pop();
    const setStats = normalizeSetPlayerStats(sm.format_override?.setPlayerStats, sets.length);
    const setRallyLogs = normalizeSetRallyLogs(sm.format_override?.setRallyLogs, sets.length);
    setStats[setIdx] = cloneStatRow(snap.statRow);
    sets[setIdx] = { a: Number(snap.setScore.a) || 0, b: Number(snap.setScore.b) || 0 };
    if (Array.isArray(snap.prevLogs)) {
        setRallyLogs[setIdx] = [...snap.prevLogs];
    } else if (setRallyLogs[setIdx].length > 0) {
        setRallyLogs[setIdx] = setRallyLogs[setIdx].slice(0, -1);
    }

    if (typeof snap.courtFlipped === 'boolean') {
        if (!appState.adminState.courtFlippedBySet) appState.adminState.courtFlippedBySet = {};
        appState.adminState.courtFlippedBySet[key] = snap.courtFlipped;
    }
    const { pairA, pairB } = getSubMatchPairObjects(sm);
    setSetRallyState(subId, setIdx, normalizeRallyState(snap.rally, pairA, pairB));
    commitSetStatsAndScore(sm, setIdx, setStats, sets, setRallyLogs);
}

async function handleAction(action, el, event) {
    if (action === 'toggle-tv-mode') {
        appState.tvMode = !appState.tvMode;
        if (!appState.tvMode) appState.tvCourtId = null;
        renderAll();
        return;
    }

    if (action === 'tv-unmute-video') {
        liveTvViewer.setMuted(false);
        for (const viewer of tvMultiViewers.values()) {
            viewer.setMuted(false);
        }
        el.textContent = 'Đã bật tiếng';
        el.classList.add('is-active');
        return;
    }

    if (action === 'tv-toggle-fit') {
        const videoEl = document.getElementById('tv-live-video');
        if (videoEl) {
            const isContain = videoEl.classList.toggle('is-contain');
            el.textContent = isContain ? '⤢ Lấp đầy' : '⤢ Vừa khung';
        }
        return;
    }

    if (action === 'tv-fullscreen') {
        const stageEl = document.querySelector('.tv-court-shell') || document.querySelector('.tv-video-stage');
        if (!stageEl) return;
        if (document.fullscreenElement) {
            await document.exitFullscreen().catch(() => {});
        } else {
            await stageEl.requestFullscreen?.().catch(() => {});
        }
        return;
    }

    if (action === 'open-record-overlay') {
        if (!appState.isAdmin) return;
        const ctrl = appState.adminState.liveController;
        const tm = (appState.data?.teamMatches || []).find((m) => m.id === el.dataset.matchId);
        const sm = (appState.data?.subMatches || []).find((s) => s.id === el.dataset.subId);
        if (sm && sm.status !== 'live' && sm.status !== 'completed' && !canActivateLiveSubMatch(sm.id)) {
            return;
        }
        const detectedCourt = normalizeCourtCode(sm?.format_override?.court || tm?.court || ctrl.courtId || '01') || '01';
        ctrl.open = true;
        ctrl.courtId = detectedCourt;
        ctrl.teamMatchId = el.dataset.matchId || '';
        ctrl.subMatchId = el.dataset.subId || '';
        ctrl.setIdx = Number(el.dataset.setIdx) || 0;
        document.body.classList.add('live-recording-fullscreen');
        appState.modal = { type: 'live-camera' };
        renderModal();

        // Automatically mark the sub_match (and team_match) as 'live' (Đang đấu) when entering Ghi hình
        if (sm && sm.status !== 'live' && sm.status !== 'completed') {
            store.updateSubMatch(sm.id, { status: 'live' })
                .then((nextState) => {
                    appState.data = nextState;
                    const hud = document.getElementById('live-hud-scoreboard');
                    if (hud) hud.innerHTML = renderLiveHudScoreboardHtml(appState.data, ctrl);
                })
                .catch(() => {});
        }
        if (tm && tm.status !== 'live' && tm.status !== 'completed') {
            store.updateTeamMatch(tm.id, { status: 'live' })
                .then((nextState) => { appState.data = nextState; })
                .catch(() => {});
        }

        const overlayEl = document.getElementById('live-camera-overlay');
        if (overlayEl) {
            await overlayEl.requestFullscreen?.().catch(() => {});
            await screen.orientation?.lock?.('landscape').catch(() => {});
        }
        const videoEl = document.getElementById('live-camera-preview');
        if (videoEl) {
            try {
                await livePublisher.startPreview(videoEl, { facingMode: ctrl.facingMode });
                ctrl.hasPreview = true;
                videoEl.play?.().catch(() => {});

                // If this court/match already has a 'live' stream in DB (e.g. phone reloaded),
                // automatically resume publishing to that LiveKit room!
                const existingLive = (appState.data?.matchStreams || []).find(
                    (s) => normalizeCourtCode(s.court_id) === detectedCourt
                        && s.team_match_id === ctrl.teamMatchId
                        && s.status === 'live'
                );
                if (existingLive && store.mode === 'supabase' && livePublisher.connectionState !== 'live') {
                    const deviceId = getOrCreateDeviceId();
                    const tokenData = await store.getPublisherToken(existingLive.id, deviceId);
                    await livePublisher.connectAndPublish({ url: tokenData.url, token: tokenData.token });
                    showToast(`Đã kết nối lại luồng Camera Sân ${detectedCourt}!`);
                }
            } catch (err) {
                showToast(err.message || 'Không thể mở / kết nối camera.', true);
            }
        }
        return;
    }

    if (action === 'live-swap-sides') {
        const ctrl = appState.adminState.liveController;
        ctrl.swapSides = !ctrl.swapSides;
        const hud = document.getElementById('live-hud-scoreboard');
        if (hud) hud.innerHTML = renderLiveHudScoreboardHtml(appState.data, ctrl);
        return;
    }

    if (action === 'live-swap-pair-a') {
        const ctrl = appState.adminState.liveController;
        ctrl.swapPairA = !ctrl.swapPairA;
        const hud = document.getElementById('live-hud-scoreboard');
        if (hud) hud.innerHTML = renderLiveHudScoreboardHtml(appState.data, ctrl);
        return;
    }

    if (action === 'live-swap-pair-b') {
        const ctrl = appState.adminState.liveController;
        ctrl.swapPairB = !ctrl.swapPairB;
        const hud = document.getElementById('live-hud-scoreboard');
        if (hud) hud.innerHTML = renderLiveHudScoreboardHtml(appState.data, ctrl);
        return;
    }

    if (action === 'open-live-controller') {
        if (!appState.isAdmin) return;
        const ctrl = appState.adminState.liveController;
        ctrl.open = true;
        if (el.dataset.courtId) ctrl.courtId = normalizeCourtCode(el.dataset.courtId);
        if (el.dataset.matchId) ctrl.teamMatchId = el.dataset.matchId;
        ctrl.subMatchId = el.dataset.subId || '';
        appState.modal = { type: 'live-camera' };
        renderModal();
        return;
    }

    if (action === 'close-live-controller') {
        try { screen.orientation?.unlock?.(); } catch {}
        if (document.fullscreenElement) {
            await document.exitFullscreen().catch(() => {});
        }
        await livePublisher.disconnect({ stopCamera: true });
        document.body.classList.remove('live-recording-fullscreen');
        appState.adminState.liveController.open = false;
        if (appState.modal?.type === 'live-camera') {
            appState.modal = null;
        }
        renderAll();
        return;
    }

    if (action === 'live-start-camera') {
        try {
            const videoEl = document.getElementById('live-camera-preview');
            await livePublisher.startPreview(videoEl, {
                facingMode: appState.adminState.liveController.facingMode
            });
            appState.adminState.liveController.hasPreview = true;
            const overlay = document.querySelector('.live-preview-overlay');
            if (overlay) overlay.remove();
            showToast('Camera đã sẵn sàng!');
        } catch (err) {
            showToast(err.message || 'Không thể mở camera.', true);
        }
        return;
    }

    if (action === 'live-switch-camera') {
        try {
            const videoEl = document.getElementById('live-camera-preview');
            await livePublisher.switchCamera(videoEl);
            el.textContent = 'Đổi Cam';
        } catch (err) {
            showToast(err.message || 'Không thể đổi camera.', true);
        }
        return;
    }

    if (action === 'live-toggle-mic') {
        const enabled = await livePublisher.toggleMic();
        el.textContent = enabled ? 'Mic: Bật' : 'Mic: Tắt';
        return;
    }

    if (action === 'live-go-live') {
        if (!appState.isAdmin) return;
        const ctrl = appState.adminState.liveController;
        const courtId = normalizeCourtCode(el.dataset.courtId || ctrl.courtId || '01');
        const teamMatchId = el.dataset.matchId || ctrl.teamMatchId;
        const subMatchId = el.dataset.subId || ctrl.subMatchId || null;
        if (!teamMatchId) {
            showToast('Vui lòng chọn trận đấu trước khi bấm Live.', true);
            return;
        }
        ctrl.busy = true;
        el.disabled = true;
        el.textContent = 'Đang kết nối Live...';
        try {
            const videoEl = document.getElementById('live-camera-preview');
            if (!livePublisher.mediaStream && videoEl) {
                await livePublisher.startPreview(videoEl, { facingMode: ctrl.facingMode });
            }
            const deviceId = getOrCreateDeviceId();
            const { stream } = await store.createOrGetStream({
                courtId,
                teamMatchId,
                subMatchId,
                publisherId: deviceId
            });
            if (store.mode === 'supabase') {
                const tokenData = await store.getPublisherToken(stream.id, deviceId);
                await livePublisher.connectAndPublish({ url: tokenData.url, token: tokenData.token });
            }
            await store.startLiveStream(stream.id, deviceId);
            appState.data = await store.fetchState();
            ctrl.busy = false;
            showToast(`Court ${courtId} đang phát LIVE & ghi hình!`);
            const hud = document.getElementById('live-hud-scoreboard');
            if (hud) hud.innerHTML = renderLiveHudScoreboardHtml(appState.data, ctrl);
            const ctaWrap = document.querySelector('.live-hud-controls-right');
            if (ctaWrap) {
                ctaWrap.innerHTML = `
                    <button type="button" class="live-hud-stop-btn" data-action="live-stop-live" data-stream-id="${escapeHtml(stream.id)}">Kết thúc</button>
                    <button type="button" class="live-hud-btn" data-action="close-live-controller">Đóng</button>
                `;
            }
            if (!document.getElementById('live-camera-overlay')) {
                renderAll();
            }
        } catch (err) {
            ctrl.busy = false;
            el.disabled = false;
            el.textContent = 'Bắt đầu';
            showToast(err.message || 'Không thể bắt đầu livestream.', true);
        }
        return;
    }

    if (action === 'save-tour-archive') {
        if (!appState.isAdmin || !appState.data) return;
        const inputEl = document.getElementById('archive-title-input');
        const title = String(inputEl?.value || appState.data.tournament?.name || 'Tour').trim();
        if (!title) {
            showToast('Vui lòng nhập tên Tour cần lưu.', true);
            return;
        }
        try {
            const config = normalizeConfig(appState.data.tournament?.config);
            const standings = calculateStandings(appState.data.teams, appState.data.teamMatches, appState.data.subMatches, config);
            const championName = standings[0]?.team?.name || '';
            const entry = {
                id: `arc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                title,
                subtitle: appState.data.tournament?.subtitle || '',
                champion_name: championName,
                teams_count: (appState.data.teams || []).length,
                matches_count: (appState.data.teamMatches || []).length,
                snapshot: {
                    tournament: appState.data.tournament,
                    teams: appState.data.teams || [],
                    teamPairs: appState.data.teamPairs || [],
                    teamMatches: appState.data.teamMatches || [],
                    subMatches: appState.data.subMatches || [],
                    matchRecordings: appState.data.matchRecordings || []
                },
                archived_at: new Date().toISOString()
            };
            const res = await store.saveArchive(entry);
            appState.adminState.archives = res.rows || [];
            appState.adminState.archivesTableMissing = Boolean(res.tableMissing);
            showToast(`Đã lưu "${title}" vào Lịch sử Tour!`);
            renderAll();
        } catch (err) {
            showToast(err.message || 'Không thể lưu lịch sử Tour.', true);
        }
        return;
    }

    if (action === 'view-tour-archive') {
        const arc = (appState.adminState.archives || []).find((a) => a.id === el.dataset.archiveId);
        if (!arc) return;
        appState.viewingArchive = arc;
        appState.activeTab = 'standings';
        renderAll();
        return;
    }

    if (action === 'exit-tour-archive') {
        appState.viewingArchive = null;
        renderAll();
        return;
    }

    if (action === 'restore-tour-archive') {
        if (!appState.isAdmin) return;
        const arc = (appState.adminState.archives || []).find((a) => a.id === el.dataset.archiveId);
        if (!arc?.snapshot) return;
        const ok = await showConfirmDialog({
            title: 'Khôi phục Tour này làm giải hiện tại?',
            message: `Dữ liệu giải hiện tại sẽ được thay thế bằng "${arc.title}". Hãy chắc chắn bạn đã lưu Tour hiện tại nếu cần.`,
            confirmText: 'Khôi phục',
            tone: 'danger'
        });
        if (!ok) return;
        try {
            appState.data = await store.importFullState(arc.snapshot);
            appState.viewingArchive = null;
            showToast(`Đã khôi phục "${arc.title}"!`);
            renderAll();
        } catch (err) {
            showToast(err.message || 'Không thể khôi phục Tour.', true);
        }
        return;
    }

    if (action === 'delete-tour-archive') {
        if (!appState.isAdmin) return;
        const arcId = el.dataset.archiveId;
        if (!arcId) return;
        const ok = await showConfirmDialog({
            title: 'Xóa lịch sử Tour?',
            message: 'Bản lưu lịch sử Tour này sẽ bị xóa vĩnh viễn.',
            confirmText: 'Xóa',
            tone: 'danger'
        });
        if (!ok) return;
        try {
            const res = await store.deleteArchive(arcId);
            appState.adminState.archives = res.rows || [];
            if (appState.viewingArchive?.id === arcId) appState.viewingArchive = null;
            showToast('Đã xóa lịch sử Tour!');
            renderAll();
        } catch (err) {
            showToast(err.message || 'Không thể xóa lịch sử Tour.', true);
        }
        return;
    }

    if (action === 'delete-match-recording') {
        if (!appState.isAdmin) return;
        const recId = el.dataset.recordingId;
        if (!recId) return;
        const ok = await showConfirmDialog({
            title: 'Xóa video trận đấu?',
            message: 'Video này sẽ bị xóa khỏi phần xem lại trong chi tiết trận đấu.',
            confirmText: 'Xóa video',
            tone: 'danger'
        });
        if (!ok) return;
        try {
            appState.data = await store.deleteRecording(recId);
            showToast('Đã xóa video!');
            renderAll();
        } catch (err) {
            showToast(err.message || 'Không thể xóa video.', true);
        }
        return;
    }

    if (action === 'live-stop-live') {
        if (!appState.isAdmin) return;
        const streamId = el.dataset.streamId;
        if (!streamId) return;
        const ctrl = appState.adminState.liveController;
        ctrl.busy = true;
        el.disabled = true;
        el.textContent = 'Đang lưu...';
        try {
            try { screen.orientation?.unlock?.(); } catch {}
            if (document.fullscreenElement) {
                await document.exitFullscreen().catch(() => {});
            }
            await livePublisher.disconnect({ stopCamera: true });
            await store.stopLiveStream(streamId);
            document.body.classList.remove('live-recording-fullscreen');
            ctrl.open = false;
            ctrl.busy = false;
            if (appState.modal?.type === 'live-camera') {
                appState.modal = null;
            }
            appState.data = await store.fetchState();
            showToast('Đã kết thúc Livestream. Video đang được xử lý lưu lại!');
            renderAll();
        } catch (err) {
            ctrl.busy = false;
            el.disabled = false;
            el.textContent = 'Kết thúc';
            showToast(err.message || 'Lỗi khi kết thúc livestream.', true);
        }
        return;
    }

    if (action === 'share-link') {
        const shareUrl = window.location.href;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(shareUrl);
                showToast('Đã sao chép link bảng điểm để chia sẻ!');
            } else {
                showToast(`Link giải: ${shareUrl}`);
            }
        } catch {
            showToast(`Link giải: ${shareUrl}`);
        }
        return;
    }

    if (action === 'switch-tab') {
        appState.tvMode = false;
        const nextTab = el.dataset.tab;
        if (nextTab === 'admin' && !appState.isAdmin) {
            appState.modal = { type: 'login', error: '' };
        } else {
            appState.activeTab = nextTab;
            if (nextTab === 'admin' && appState.isAdmin && ['registrations', 'teams', 'schedule'].includes(appState.adminState.subtab)) {
                await loadAdminRegistrations({ rerenderAfter: false });
            }
        }
        document.body.classList.remove('mobile-header-hidden');
        renderAll();
        return;
    }

    if (action === 'go-admin') {
        if (appState.isAdmin) {
            appState.tvMode = false;
            appState.activeTab = 'admin';
            renderAll();
        }
        return;
    }

    if (action === 'open-login') {
        appState.modal = { type: 'login', error: '' };
        renderModal();
        return;
    }

    if (action === 'open-setup-help') {
        appState.modal = { type: 'setup-help' };
        renderModal();
        return;
    }

    if (action === 'confirm-ok') {
        resolveConfirmModal(true);
        return;
    }

    if (action === 'confirm-cancel') {
        if (el.classList.contains('modal-backdrop') && event?.target !== el) {
            return;
        }
        resolveConfirmModal(false);
        return;
    }

    if (action === 'close-modal') {
        if (el.classList.contains('modal-backdrop') && event?.target !== el) {
            return;
        }
        appState.modal = null;
        renderModal();
        return;
    }

    if (action === 'view-team') {
        appState.modal = { type: 'team', teamId: el.dataset.teamId };
        renderModal();
        return;
    }

    if (action === 'view-match-detail') {
        appState.modal = { type: 'match-detail', matchId: el.dataset.matchId };
        renderModal();
        return;
    }

    if (action === 'refresh-data') {
        try {
            appState.data = await store.fetchState();
            showToast('Đã làm mới bảng điểm mới nhất.');
            renderAll();
        } catch (err) {
            showToast(err.message || 'Lỗi làm mới dữ liệu.', true);
        }
        return;
    }

    if (action === 'filter-status') {
        appState.filters.status = el.dataset.value || 'all';
        renderMainContent();
        return;
    }

    if (action === 'filter-round-btn') {
        appState.filters.round = el.dataset.round || 'all';
        appState.activeTab = 'matches';
        renderAll();
        return;
    }

    if (action === 'admin-subtab') {
        if (!appState.isAdmin) return;
        appState.adminState.subtab = el.dataset.subtab || 'scores';
        syncUrlHashWithTab(false);
        if (['registrations', 'teams', 'schedule'].includes(appState.adminState.subtab)) {
            await loadAdminRegistrations({ rerenderAfter: false });
        }
        renderMainContent();
        return;
    }

    if (action === 'set-add-match-mode') {
        if (!appState.isAdmin) return;
        const nextMode = el.dataset.mode === 'training' ? 'training' : 'team';
        appState.adminState.addMatchMode = nextMode;
        if (nextMode === 'training' && (!appState.adminState.registrations || appState.adminState.registrations.length === 0)) {
            await loadAdminRegistrations({ rerenderAfter: false });
        }
        renderMainContent();
        return;
    }

    if (action === 'admin-edit-match') {
        if (!appState.isAdmin) return;
        appState.modal = null;
        appState.tvMode = false;
        appState.activeTab = 'admin';
        appState.adminState.subtab = 'scores';
        appState.adminState.selectedMatchId = el.dataset.matchId;
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
    }

    if (action === 'admin-logout') {
        await store.signOutAdmin();
        appState.isAdmin = false;
        appState.adminEmail = null;
        appState.adminState.registrations = [];
        appState.adminState.registrationsTableMissing = false;
        appState.activeTab = 'standings';
        showToast('Đã đăng xuất chế độ Quản trị.');
        renderAll();
        return;
    }

    if (action === 'register-another') {
        appState.registerState = { submitting: false, error: '', submittedReceipt: null };
        renderMainContent();
        return;
    }

    if (action === 'reset-register-form') {
        appState.registerState.error = '';
        return;
    }

    if (action === 'copy-register-link') {
        if (!appState.isAdmin) return;
        const inputEl = document.getElementById('admin-register-link-input');
        const linkVal = inputEl?.value || '';
        if (!linkVal) return;
        try {
            if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(linkVal);
            else showToast(`Link Form: ${linkVal}`);
            showToast('Đã sao chép link Form Đăng Ký!');
        } catch {
            showToast(`Link Form: ${linkVal}`);
        }
        return;
    }

    if (action === 'copy-reg-sql') {
        if (!appState.isAdmin) return;
        try {
            if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(REGISTRATION_TABLE_SQL);
            showToast('Đã sao chép đoạn SQL tạo bảng Đăng ký người chơi!');
        } catch {
            showToast('Hãy bôi đen và copy đoạn SQL trực tiếp từ khung bên dưới.', true);
        }
        return;
    }

    if (action === 'toggle-registration-open') {
        if (!appState.isAdmin || !appState.data) return;
        const curCfg = normalizeConfig(appState.data.tournament?.config);
        const nextOpen = !curCfg.registrationOpen;
        try {
            setSaveStatus('Đang lưu...');
            appState.data = await store.updateTournament({
                config: { ...curCfg, registrationOpen: nextOpen }
            });
            setSaveStatus('Đã lưu ✓');
            showToast(nextOpen ? 'Đã MỞ Form nhận đơn đăng ký người chơi.' : 'Đã TẠM ĐÓNG Form đăng ký người chơi.');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message || 'Không thể đổi trạng thái Form.', true);
        }
        return;
    }

    if (action === 'refresh-registrations') {
        if (!appState.isAdmin) return;
        await loadAdminRegistrations({ rerenderAfter: true });
        showToast('Đã cập nhật danh sách đăng ký mới nhất.');
        return;
    }

    if (action === 'export-registrations-csv') {
        if (!appState.isAdmin) return;
        downloadRegistrationsCsv(appState.adminState.registrations || []);
        showToast('Đã tải xuống file CSV danh sách người chơi.');
        return;
    }

    if (action === 'toggle-reg-status') {
        if (!appState.isAdmin) return;
        const regId = el.dataset.regId;
        const nextStatus = el.dataset.nextStatus === 'approved' ? 'approved' : 'pending';
        try {
            setSaveStatus('Đang lưu...');
            const res = await store.updateRegistration(regId, { status: nextStatus });
            appState.adminState.registrations = res?.rows || [];
            setSaveStatus('Đã lưu ✓');
            renderMainContent();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message || 'Không thể cập nhật trạng thái.', true);
        }
        return;
    }

    if (action === 'edit-registration') {
        if (!appState.isAdmin) return;
        const regId = el.dataset.regId;
        const reg = (appState.adminState.registrations || []).find((r) => r.id === regId);
        if (!reg) return;
        appState.modal = { type: 'edit-registration', regId };
        renderModal();
        return;
    }

    if (action === 'delete-registration') {
        if (!appState.isAdmin) return;
        const regId = el.dataset.regId;
        const ok = await showConfirmDialog({
            title: 'Xóa đơn đăng ký?',
            message: 'Đơn đăng ký này sẽ bị xóa khỏi danh sách và không thể hoàn tác.',
            confirmLabel: 'Xóa'
        });
        if (!ok) return;
        try {
            setSaveStatus('Đang xóa...');
            const res = await store.deleteRegistration(regId);
            appState.adminState.registrations = res?.rows || [];
            setSaveStatus('Đã xóa ✓');
            showToast('Đã xóa đơn đăng ký.');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message || 'Không thể xóa đơn.', true);
        }
        return;
    }

    if (action === 'quick-match-status') {
        if (!appState.isAdmin) return;
        const matchId = el.dataset.matchId;
        const nextStatus = el.dataset.status;
        try {
            setSaveStatus('Đang lưu...');
            appState.data = await store.updateTeamMatch(matchId, { status: nextStatus });
            setSaveStatus('Đã lưu ✓');
            showToast(nextStatus === 'live' ? 'Đã bật trạng thái LIVE!' : (nextStatus === 'completed' ? 'Đã hoàn thành Team Match!' : 'Đã chuyển sang Sắp đấu.'));
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message, true);
        }
        return;
    }

    if (action === 'quick-sub-status') {
        if (!appState.isAdmin) return;
        await applySubMatchQueueStatus(el.dataset.subId, el.dataset.status);
        return;
    }

    if (action === 'apply-match-level-order') {
        if (!appState.isAdmin || !appState.data) return;
        const matchId = el.dataset.matchId;
        const rawOrder = el.dataset.order || '3-2-1';
        const tm = appState.data.teamMatches.find((m) => m.id === matchId);
        if (!tm) return;
        const config = normalizeConfig(appState.data.tournament?.config);
        const orderArr = normalizeLevelOrder(rawOrder, config.levelsCount);
        const pairs = appState.data.teamPairs || [];
        const evalTm = evaluateTeamMatch(tm, appState.data.subMatches, config);
        const sortedSubs = [...evalTm.subMatches].sort((a, b) => {
            const idxA = orderArr.indexOf(Number(a.level_index) || 1);
            const idxB = orderArr.indexOf(Number(b.level_index) || 1);
            return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
        });
        // Ensure each sub-match is strictly head-to-head by its level_index
        for (const subItem of sortedSubs) {
            const realSm = appState.data.subMatches.find((x) => x.id === subItem.id);
            if (!realSm) continue;
            const lvl = Number(realSm.level_index) || 1;
            const h2hA = pairs.find((p) => p.team_id === tm.team_a_id && Number(p.level_index) === lvl);
            const h2hB = pairs.find((p) => p.team_id === tm.team_b_id && Number(p.level_index) === lvl);
            if (h2hA) realSm.pair_a_id = h2hA.id;
            if (h2hB) realSm.pair_b_id = h2hB.id;
            if (realSm.format_override) {
                delete realSm.format_override.levelA;
                delete realSm.format_override.levelB;
            }
        }
        await persistSubMatchOrders(sortedSubs, `Đã sắp thứ tự lượt thi đấu cố định Head-to-Head: ${orderArr.map((l) => `Group ${l}`).join(' → ')}!`);
        return;
    }

    if (action === 'move-sub-order') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = el.dataset.subId;
        const dir = el.dataset.dir;
        const targetSm = appState.data.subMatches.find((x) => x.id === subId);
        if (!targetSm) return;
        const tm = appState.data.teamMatches.find((m) => m.id === targetSm.team_match_id);
        if (!tm) return;
        const config = normalizeConfig(appState.data.tournament?.config);
        const evalTm = evaluateTeamMatch(tm, appState.data.subMatches, config);
        const list = [...evalTm.subMatches];
        const idx = list.findIndex((x) => x.id === subId);
        const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
        if (idx < 0 || swapIdx < 0 || swapIdx >= list.length) return;
        [list[idx], list[swapIdx]] = [list[swapIdx], list[idx]];
        await persistSubMatchOrders(list, 'Đã cập nhật thứ tự cặp đấu.');
        return;
    }

    if (action === 'quick-sub-court') {
        if (!appState.isAdmin) return;
        const nextCourt = String(el.dataset.court || '').trim();
        await updateSubMatchOverrideFields(
            el.dataset.subId,
            { court: nextCourt },
            nextCourt ? `Đã gán cặp sang ${nextCourt}.` : 'Đã đưa cặp về dùng sân chung của trận.'
        );
        return;
    }

    if (action === 'select-rally-role') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = el.dataset.subId;
        const setIdx = Number(el.dataset.setIdx);
        const sm = appState.data.subMatches.find((x) => x.id === subId);
        if (!sm) return;
        const { pairA, pairB } = getSubMatchPairObjects(sm);
        const cur = getSetRallyState(subId, setIdx, pairA, pairB);
        setSetRallyState(subId, setIdx, selectRallyRole(cur, el.dataset.role, el.dataset.slot, pairA, pairB));
        renderAll();
        return;
    }

    if (action === 'swap-court-order') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = el.dataset.subId;
        const setIdx = Number(el.dataset.setIdx);
        const side = el.dataset.side;
        const sm = appState.data.subMatches.find((x) => x.id === subId);
        if (!sm) return;
        const { pairA, pairB } = getSubMatchPairObjects(sm);
        const cur = getSetRallyState(subId, setIdx, pairA, pairB);
        setSetRallyState(subId, setIdx, swapRallyCourtOrder(cur, side, pairA, pairB));
        renderAll();
        return;
    }

    if (action === 'toggle-fixed-order') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = el.dataset.subId;
        const setIdx = Number(el.dataset.setIdx);
        const side = el.dataset.side;
        const sm = appState.data.subMatches.find((x) => x.id === subId);
        if (!sm) return;
        const { pairA, pairB } = getSubMatchPairObjects(sm);
        const cur = getSetRallyState(subId, setIdx, pairA, pairB);
        const next = toggleRallyFixedOrder(cur, side, pairA, pairB);
        setSetRallyState(subId, setIdx, next);
        const isNowOn = side === 'a' ? next.fixedA : next.fixedB;
        showToast(isNowOn
            ? 'Đã BẬT Cố định vị trí (Stacking): khi hết lượt phát, cặp sẽ tự động trả về vị trí Phải/Trái hiện tại.'
            : 'Đã TẮT Cố định vị trí: giữ nguyên vị trí luân chuyển thông thường.');
        renderAll();
        return;
    }

    if (action === 'swap-court-sides') {
        if (!appState.isAdmin) return;
        const subId = el.dataset.subId;
        const setIdx = Number(el.dataset.setIdx);
        if (!subId) return;
        const key = `${subId}:${setIdx}`;
        if (!appState.adminState.courtFlippedBySet) appState.adminState.courtFlippedBySet = {};
        appState.adminState.courtFlippedBySet[key] = !appState.adminState.courtFlippedBySet[key];
        renderAll();
        return;
    }

    if (action === 'set-serve-turn') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = el.dataset.subId;
        const setIdx = Number(el.dataset.setIdx);
        const sm = appState.data.subMatches.find((x) => x.id === subId);
        if (!sm) return;
        const { pairA, pairB } = getSubMatchPairObjects(sm);
        const cur = getSetRallyState(subId, setIdx, pairA, pairB);
        setSetRallyState(subId, setIdx, normalizeRallyState({ ...cur, serveTurn: Number(el.dataset.turn) }, pairA, pairB));
        renderAll();
        return;
    }

    if (action === 'view-set-history') {
        const returnToMatchId = appState.modal?.type === 'match-detail'
            ? appState.modal.matchId
            : (appState.modal?.returnToMatchId || null);
        appState.modal = {
            type: 'set-history',
            subId: el.dataset.subId,
            setIdx: Math.max(0, Number(el.dataset.setIdx) || 0),
            filter: 'all',
            sortDesc: false,
            returnToMatchId
        };
        renderModal();
        return;
    }

    if (action === 'switch-history-set' && appState.modal?.type === 'set-history') {
        appState.modal.setIdx = Math.max(0, Number(el.dataset.setIdx) || 0);
        renderModal();
        return;
    }

    if (action === 'history-filter' && appState.modal?.type === 'set-history') {
        appState.modal.filter = el.dataset.filter === 'scored' ? 'scored' : 'all';
        renderModal();
        return;
    }

    if (action === 'history-sort' && appState.modal?.type === 'set-history') {
        appState.modal.sortDesc = !appState.modal.sortDesc;
        renderModal();
        return;
    }

    if (action === 'step-set-score') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = el.dataset.subId;
        const setIdx = Number(el.dataset.setIdx);
        const side = el.dataset.side === 'b' ? 'b' : 'a';
        const delta = Number(el.dataset.delta) || 0;
        const sm = appState.data.subMatches.find((x) => x.id === subId);
        if (!sm || !Array.isArray(sm.sets) || !sm.sets[setIdx]) return;
        const curVal = Number(sm.sets[setIdx][side]) || 0;
        updateBasicSetScore(subId, setIdx, side, curVal + delta);
        return;
    }

    if (action === 'rally-outcome') {
        if (!appState.isAdmin) return;
        applyRallyOutcome(el.dataset.subId, Number(el.dataset.setIdx), el.dataset.outcome);
        return;
    }

    if (action === 'undo-rally-outcome') {
        if (!appState.isAdmin) return;
        undoLastRallyOutcome(el.dataset.subId, Number(el.dataset.setIdx));
        return;
    }

    if (action === 'reset-set-stats') {
        if (!appState.isAdmin) return;
        resetSetStats(el.dataset.subId, Number(el.dataset.setIdx));
        return;
    }

    if (action === 'add-set') {
        if (!appState.isAdmin) return;
        const subId = el.dataset.subId;
        const sm = appState.data?.subMatches.find((x) => x.id === subId);
        if (!sm) return;
        if (Array.isArray(sm.sets) && sm.sets.length >= 3) {
            showToast('Tối đa 3 Set cho mỗi trận đấu.', true);
            return;
        }
        sm.sets = [...(sm.sets || []), { a: 0, b: 0 }];
        if (sm.status === 'completed') sm.status = 'live';
        queueSubMatchSave(subId);
        renderAll();
        return;
    }

    if (action === 'remove-set') {
        if (!appState.isAdmin) return;
        const subId = el.dataset.subId;
        const setIdx = Number(el.dataset.setIdx);
        const sm = appState.data?.subMatches.find((x) => x.id === subId);
        if (!sm || !Array.isArray(sm.sets) || sm.sets.length <= 1) return;
        sm.sets = sm.sets.filter((_, idx) => idx !== setIdx);
        if (Array.isArray(sm.format_override?.setPlayerStats)) {
            sm.format_override.setPlayerStats = sm.format_override.setPlayerStats.filter((_, idx) => idx !== setIdx);
        }
        if (Array.isArray(sm.format_override?.setRallyLogs)) {
            sm.format_override.setRallyLogs = sm.format_override.setRallyLogs.filter((_, idx) => idx !== setIdx);
        }
        for (const bag of [appState.adminState.rallyBySet, appState.adminState.rallyUndoBySet]) {
            if (!bag) continue;
            for (const key of Object.keys(bag)) {
                if (key.startsWith(`${subId}:`)) delete bag[key];
            }
        }
        syncSubMatchLifecycle(sm);
        queueSubMatchSave(subId);
        renderAll();
        return;
    }

    if (action === 'save-all-roster') {
        if (!appState.isAdmin) return;
        try {
            const { draftTeams, draftPairs } = collectRosterDraftFromDom();
            const { teamPairs: normalizedPairs } = reconcileTeamPairsDisplayNames(draftPairs, appState.adminState.registrations || []);
            const duplicates = findDuplicateRosterPlayers(normalizedPairs);
            if (duplicates.length > 0) {
                const d = duplicates[0];
                showToast(`Người chơi "${d.name}" bị chọn trùng ở ${d.slots.join(', ')}. Mỗi người chơi chỉ được xếp 1 vị trí.`, true);
                return;
            }
            setSaveStatus('Đang lưu đội hình...');
            appState.data = await store.saveAllRoster(draftTeams, normalizedPairs);
            setSaveStatus('Đã lưu ✓');
            showToast('Đã cập nhật tên đội và đội hình cố định!');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi lưu!', true);
            showToast(err.message || 'Lỗi lưu đội hình.', true);
        }
        return;
    }

    if (action === 'set-awards-visibility') {
        if (!appState.isAdmin || !appState.data) return;
        const nextVisibility = String(el.dataset.visibility || 'public');
        if (!['public', 'anonymous', 'hidden'].includes(nextVisibility)) return;
        const currentCfg = normalizeConfig(appState.data.tournament?.config);
        try {
            setSaveStatus('Đang lưu...');
            appState.data = await store.updateTournament({
                config: {
                    ...currentCfg,
                    awardsVisibility: nextVisibility,
                    awardsMaskSeed: currentCfg.awardsMaskSeed || 1
                }
            });
            setSaveStatus('Đã lưu ✓');
            const labelMap = {
                public: 'Đã bật chế độ Công khai Bảng Vinh Danh & Point.',
                anonymous: 'Đã bật chế độ Ẩn danh mã 3 số (random mới mỗi lần mở trang).',
                hidden: 'Đã ẩn hoàn toàn Bảng Vinh Danh & Point khỏi người xem.'
            };
            showToast(labelMap[nextVisibility]);
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message || 'Không thể cập nhật chế độ hiển thị.', true);
        }
        return;
    }

    if (action === 'set-awards-top-limit') {
        if (!appState.isAdmin || !appState.data) return;
        const nextLimit = Number(el.dataset.limit);
        if (![3, 5, 10, 0].includes(nextLimit)) return;
        const currentCfg = normalizeConfig(appState.data.tournament?.config);
        try {
            setSaveStatus('Đang lưu...');
            appState.data = await store.updateTournament({
                config: {
                    ...currentCfg,
                    awardsTopLimit: nextLimit
                }
            });
            setSaveStatus('Đã lưu ✓');
            showToast(nextLimit === 0 ? 'Đã bật hiển thị tất cả người chơi & cặp đôi.' : `Đã chuyển hiển thị 3 giải phụ sang Top ${nextLimit}.`);
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message || 'Không thể cập nhật số lượng hiển thị.', true);
        }
        return;
    }

    if (action === 'toggle-sub-lineup-edit') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = el.dataset.subId;
        if (!subId) return;
        const nextOpen = !appState.adminState.lineupEditSubs?.[subId];
        appState.adminState.lineupEditSubs = {
            ...(appState.adminState.lineupEditSubs || {}),
            [subId]: nextOpen
        };
        if (nextOpen && (!appState.adminState.registrations || appState.adminState.registrations.length === 0)) {
            await loadAdminRegistrations({ rerenderAfter: false });
        }
        renderMainContent();
        return;
    }

    if (action === 'reset-sub-lineup') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = el.dataset.subId;
        const sm = appState.data.subMatches.find((x) => x.id === subId);
        if (!sm) return;
        if (sm.status === 'live' || sm.status === 'completed') {
            showToast('Trận đã hoặc đang thi đấu không thể đặt lại đội hình.', true);
            return;
        }
        await updateSubMatchOverrideFields(
            subId,
            {
                pairAPlayer1: '',
                pairAPlayer2: '',
                pairBPlayer1: '',
                pairBPlayer2: '',
                lineupLocked: ''
            },
            'Đã đưa đội hình trận này về mặc định theo Thiết Lập Đội.'
        );
        return;
    }

    if (action === 'toggle-sub-details') {
        if (!appState.isAdmin) return;
        const subId = el.dataset.subId;
        if (!subId) return;
        const nextExpanded = !appState.adminState.expandedSubs?.[subId];
        appState.adminState.expandedSubs = {
            ...(appState.adminState.expandedSubs || {}),
            [subId]: nextExpanded
        };
        renderMainContent();
        return;
    }

    if (action === 'toggle-set-details') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = el.dataset.subId;
        const setIdx = Number(el.dataset.setIdx);
        if (!subId || !Number.isFinite(setIdx)) return;
        const key = `${subId}:${setIdx}`;
        const sm = appState.data.subMatches.find((x) => x.id === subId);
        const config = normalizeConfig(appState.data.tournament?.config);
        const ev = sm ? evaluateSubMatch(sm, config) : null;
        const isSetCompleted = Boolean(ev?.sets?.[setIdx]?.winner);
        if (isSetCompleted) return;
        const curOverride = appState.adminState.expandedSets?.[key];
        const curExpanded = typeof curOverride === 'boolean' ? curOverride : true;
        appState.adminState.expandedSets = {
            ...(appState.adminState.expandedSets || {}),
            [key]: !curExpanded
        };
        renderMainContent();
        return;
    }

    if (action === 'open-vn-date-picker') {
        const wrapper = el.closest('.vn-date-field');
        const textInput = wrapper?.querySelector('.vn-date-input');
        const nativePicker = wrapper?.querySelector('.vn-date-picker-native');
        if (!nativePicker) return;
        const iso = parseDateToISO(textInput?.value || '');
        nativePicker.value = iso || '';
        if (typeof nativePicker.showPicker === 'function') {
            try {
                nativePicker.showPicker();
                return;
            } catch {}
        }
        nativePicker.focus();
        nativePicker.click();
        return;
    }

    if (action === 'toggle-sched-edit') {
        const matchId = el.dataset.matchId;
        const panel = document.querySelector(`[data-sched-edit-panel="${CSS.escape(matchId)}"]`);
        if (panel) {
            const isNowHidden = panel.classList.toggle('hidden');
            el.setAttribute('aria-expanded', String(!isNowHidden));
            el.classList.toggle('is-open', !isNowHidden);
        }
        return;
    }

    if (action === 'delete-match') {
        if (!appState.isAdmin) return;
        const matchId = el.dataset.matchId;
        const ok = await showConfirmDialog({
            title: 'Xóa trận đấu?',
            message: 'Bạn chắc chắn muốn xóa trận đấu này cùng toàn bộ tỉ số các cặp bên trong?',
            confirmLabel: 'Xóa trận'
        });
        if (!ok) return;
        try {
            appState.data = await store.deleteTeamMatch(matchId);
            showToast('Đã xóa trận đấu.');
            renderAll();
        } catch (err) {
            showToast(err.message || 'Không thể xóa trận đấu.', true);
        }
        return;
    }

    if (action === 'export-json') {
        if (!appState.isAdmin || !appState.data) return;
        const blob = new Blob([JSON.stringify(appState.data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `pickleball-league-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('Đã tải xuống file sao lưu JSON.');
        return;
    }

    if (action === 'reset-demo') {
        if (!appState.isAdmin) return;
        if (!appState.data?.isUninitialized) {
            const ok = await showConfirmDialog({
                title: 'Khôi phục dữ liệu mẫu?',
                message: 'Toàn bộ dữ liệu hiện tại sẽ bị ghi đè về giải mẫu 6 đội × 3 cặp.',
                confirmLabel: 'Khôi phục'
            });
            if (!ok) return;
        }
        try {
            setSaveStatus('Đang khởi tạo...');
            const fresh = createInitialDemoState(appState.data?.tournament?.id || 'main');
            appState.data = await store.importFullState(fresh);
            setSaveStatus('Đã lưu ✓');
            showToast('Đã khởi tạo dữ liệu mẫu thành công!');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message || 'Không thể khởi tạo dữ liệu mẫu.', true);
        }
    }
}

document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    handleAction(target.dataset.action, target, event);
});

document.addEventListener('change', async (event) => {
    const target = event.target;

    if (target.id === 'admin-import-json-input') {
        if (!appState.isAdmin) return;
        const file = target.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const parsed = JSON.parse(text);
            appState.data = await store.importFullState(parsed);
            showToast('Đã nhập dữ liệu từ file JSON thành công!');
            renderAll();
        } catch (err) {
            showToast(`File JSON không hợp lệ: ${err.message}`, true);
        }
        target.value = '';
        return;
    }

    const action = target.dataset?.action;
    if (!action) return;

    if (action === 'filter-round') {
        appState.filters.round = target.value;
        renderMainContent();
        return;
    }

    if (action === 'live-select-court') {
        appState.adminState.liveController.courtId = normalizeCourtCode(target.value);
        renderMainContent();
        return;
    }

    if (action === 'live-select-match') {
        appState.adminState.liveController.teamMatchId = target.value;
        appState.adminState.liveController.subMatchId = '';
        renderMainContent();
        return;
    }

    if (action === 'live-select-submatch') {
        appState.adminState.liveController.subMatchId = target.value;
        return;
    }

    if (action === 'filter-team') {
        appState.filters.teamId = target.value;
        renderMainContent();
        return;
    }

    if (action === 'admin-select-match') {
        appState.adminState.selectedMatchId = target.value;
        renderMainContent();
        return;
    }

    if (action === 'set-score-input') {
        if (!appState.isAdmin) return;
        updateBasicSetScore(
            target.dataset.subId,
            Number(target.dataset.setIdx),
            target.dataset.side === 'b' ? 'b' : 'a',
            target.value
        );
        return;
    }

    if (action === 'sub-status') {
        if (!appState.isAdmin) return;
        await applySubMatchQueueStatus(target.dataset.subId, target.value);
        return;
    }

    if (action === 'sub-bestof' || action === 'sub-points') {
        if (!appState.isAdmin) return;
        const subId = target.dataset.subId;
        const sm = appState.data?.subMatches.find((x) => x.id === subId);
        if (!sm) return;

        const nextOverride = { ...(sm.format_override || {}) };
        if (action === 'sub-bestof') {
            if (target.value === 'default') delete nextOverride.bestOf;
            else nextOverride.bestOf = Number(target.value);
        } else {
            if (target.value === 'default') delete nextOverride.pointsPerSet;
            else nextOverride.pointsPerSet = Number(target.value);
        }

        const cleanOverride = Object.keys(nextOverride).length > 0 ? nextOverride : null;
        sm.format_override = cleanOverride;
        try {
            setSaveStatus('Đang lưu...');
            await store.updateSubMatch(subId, { format_override: cleanOverride });
            setSaveStatus('Đã lưu ✓');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi lưu!', true);
            showToast(err.message, true);
        }
        return;
    }

    if (action === 'sub-lineup-player') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = target.dataset.subId;
        const field = target.dataset.field;
        if (!['pairAPlayer1', 'pairAPlayer2', 'pairBPlayer1', 'pairBPlayer2'].includes(field)) return;
        const sm = appState.data.subMatches.find((x) => x.id === subId);
        if (!sm) return;
        if (sm.status === 'live' || sm.status === 'completed') {
            showToast('Trận đang đấu hoặc đã hoàn thành đã chốt đội hình, không thể đổi.', true);
            renderMainContent();
            return;
        }
        const nextVal = String(target.value || '').trim();
        const { pairA, pairB } = getSubMatchPairObjects(sm);
        const sidePair = field.startsWith('pairA') ? pairA : pairB;
        const siblingVal = field.endsWith('1') ? String(sidePair?.player_2 || '').trim() : String(sidePair?.player_1 || '').trim();
        if (nextVal && siblingVal && nextVal.toLowerCase() === siblingVal.toLowerCase()) {
            showToast(`Người chơi "${nextVal}" đã có trong cặp này rồi!`, true);
            renderMainContent();
            return;
        }
        await updateSubMatchOverrideFields(
            subId,
            { [field]: nextVal },
            'Đã cập nhật đội hình riêng cho trận này (không ảnh hưởng các vòng khác)!'
        );
        return;
    }

    if (action === 'vn-date-picker-sync') {
        const wrapper = target.closest('.vn-date-field');
        const textInput = wrapper?.querySelector('.vn-date-input');
        if (textInput) {
            textInput.value = formatDateToDDMMYYYY(target.value);
        }
        return;
    }

    if (action === 'sub-override-field') {
        if (!appState.isAdmin) return;
        const field = target.dataset.field;
        if (!['court', 'scheduledTime', 'durationMinutes', 'pairAPlayer2', 'pairBPlayer2'].includes(field)) return;
        const val = field === 'durationMinutes'
            ? (Number(target.value) > 0 ? Number(target.value) : '')
            : target.value;
        const toastMsg = field === 'durationMinutes'
            ? 'Đã cập nhật thời gian thi đấu của trận!'
            : (field === 'pairAPlayer2' || field === 'pairBPlayer2' ? 'Đã cập nhật Partner linh hoạt cho trận đấu!' : '');
        await updateSubMatchOverrideFields(
            target.dataset.subId,
            { [field]: val },
            toastMsg
        );
        return;
    }

    if (action === 'sub-pair-select') {
        if (!appState.isAdmin || !appState.data) return;
        const subId = target.dataset.subId;
        const side = target.dataset.side === 'b' ? 'b' : 'a';
        const nextPairId = String(target.value || '').trim();
        const sm = appState.data.subMatches.find((x) => x.id === subId);
        if (!sm || !nextPairId) return;
        const tm = appState.data.teamMatches.find((m) => m.id === sm.team_match_id);
        if (!tm) return;
        const config = normalizeConfig(appState.data.tournament?.config);
        const evalTm = evaluateTeamMatch(tm, appState.data.subMatches, config);
        const isEvalSubLocked = (s) => {
            const st = s?.eval?.effectiveStatus || s?.status || 'upcoming';
            return st === 'live' || st === 'completed' || Boolean(s?.eval?.isDecided);
        };
        const currentEvalSub = evalTm.subMatches.find((x) => x.id === subId);
        if (isEvalSubLocked(currentEvalSub) || sm.status === 'live' || sm.status === 'completed') {
            showToast('Trận đang đấu hoặc đã hoàn thành không thể đổi Level.', true);
            renderMainContent();
            return;
        }

        const pairs = appState.data.teamPairs || [];
        const selectedPair = pairs.find((p) => p.id === nextPairId);
        if (!selectedPair) return;

        const orderedIds = evalTm.subMatches.map((x) => x.id);
        const matchSubs = orderedIds
            .map((id) => appState.data.subMatches.find((x) => x.id === id))
            .filter(Boolean);
        const pairKey = side === 'a' ? 'pair_a_id' : 'pair_b_id';
        const oldPairId = sm[pairKey];
        const swapTarget = matchSubs.find((x) => x.id !== sm.id && x[pairKey] === nextPairId);
        if (swapTarget) {
            const swapEvalSub = evalTm.subMatches.find((x) => x.id === swapTarget.id);
            if (isEvalSubLocked(swapEvalSub) || swapTarget.status === 'live' || swapTarget.status === 'completed') {
                showToast('Level này đang thi đấu hoặc đã hoàn thành ở trận khác nên không thể đổi.', true);
                renderMainContent();
                return;
            }
        }

        const buildUpdatedSubPatch = (subObj, newPairAId, newPairBId, displayOrder) => {
            const pA = pairs.find((p) => p.id === newPairAId);
            const pB = pairs.find((p) => p.id === newPairBId);
            const lvlA = Number(pA?.level_index) || Number(subObj.level_index) || 1;
            const lvlB = Number(pB?.level_index) || Number(subObj.level_index) || 1;
            const nextOv = {
                ...(subObj.format_override || {}),
                displayOrder
            };
            if (lvlA !== lvlB) {
                nextOv.levelA = lvlA;
                nextOv.levelB = lvlB;
            } else {
                delete nextOv.levelA;
                delete nextOv.levelB;
            }
            return {
                pair_a_id: newPairAId,
                pair_b_id: newPairBId,
                level_index: lvlA,
                format_override: nextOv
            };
        };

        try {
            setSaveStatus('Đang lưu...');
            const updates = [];
            matchSubs.forEach((subObj, slotIdx) => {
                const displayOrder = slotIdx + 1;
                let targetA = subObj.pair_a_id;
                let targetB = subObj.pair_b_id;
                if (subObj.id === sm.id) {
                    targetA = side === 'a' ? nextPairId : subObj.pair_a_id;
                    targetB = side === 'b' ? nextPairId : subObj.pair_b_id;
                } else if (swapTarget && subObj.id === swapTarget.id && oldPairId && oldPairId !== nextPairId) {
                    targetA = side === 'a' ? oldPairId : subObj.pair_a_id;
                    targetB = side === 'b' ? oldPairId : subObj.pair_b_id;
                }
                const patch = buildUpdatedSubPatch(subObj, targetA, targetB, displayOrder);
                Object.assign(subObj, patch);
                updates.push({ id: subObj.id, patch });
            });

            for (const u of updates) {
                appState.data = await store.updateSubMatch(u.id, u.patch);
            }

            setSaveStatus('Đã lưu ✓');
            showToast('Đã gán Level cho trận đấu hiện tại!');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi lưu!', true);
            showToast(err.message || 'Không thể cập nhật Level ra sân.', true);
        }
        return;
    }

    if (action === 'awards-filter-team') {
        appState.awardsFilters.teamId = target.value;
        renderMainContent();
        return;
    }

    if (action === 'reg-filter-status') {
        appState.adminState.regStatusFilter = target.value || 'all';
        renderMainContent();
        return;
    }

    if (action === 'roster-player-select') {
        if (!appState.isAdmin) return;
        syncRosterPlayerSelects(target);
        return;
    }
});

document.addEventListener('input', (event) => {
    const target = event.target;
    if (target.dataset?.action === 'filter-query' || target.dataset?.action === 'awards-filter-query' || target.dataset?.action === 'reg-filter-query') {
        const inputId = target.id;
        const selStart = target.selectionStart;
        const selEnd = target.selectionEnd;

        if (target.dataset.action === 'awards-filter-query') {
            appState.awardsFilters.query = target.value;
        } else if (target.dataset.action === 'reg-filter-query') {
            appState.adminState.regQuery = target.value;
        } else if (inputId === 'teams-search-input') {
            appState.teamsQuery = target.value;
        } else {
            appState.filters.query = target.value;
        }
        renderMainContent();

        if (inputId) {
            const restored = document.getElementById(inputId);
            if (restored) {
                restored.focus();
                if (typeof selStart === 'number' && typeof selEnd === 'number') {
                    restored.setSelectionRange(selStart, selEnd);
                }
            }
        }
    }
});

document.addEventListener('submit', async (event) => {
    const form = event.target;
    event.preventDefault();

    if (form.id === 'player-registration-form') {
        const fd = new FormData(form);
        appState.registerState.submitting = true;
        appState.registerState.error = '';
        renderMainContent();
        try {
            const res = await store.submitRegistration({
                full_name: fd.get('full_name'),
                display_name: fd.get('display_name'),
                skill_level: fd.get('skill_level')
            });
            appState.registerState = {
                submitting: false,
                error: '',
                submittedReceipt: res.entry
            };
            if (appState.isAdmin) {
                await loadAdminRegistrations({ rerenderAfter: false });
            }
            renderMainContent();
        } catch (err) {
            appState.registerState = {
                submitting: false,
                error: err.message || 'Không thể gửi phiếu đăng ký.',
                submittedReceipt: null
            };
            renderMainContent();
        }
        return;
    }

    if (form.id === 'admin-login-form') {
        const fd = new FormData(form);
        try {
            const res = await store.signInAdmin({
                email: fd.get('email') ? String(fd.get('email')) : '',
                password: String(fd.get('password') || '')
            });
            appState.isAdmin = res.isAdmin;
            appState.adminEmail = res.email;
            appState.modal = null;
            appState.activeTab = 'admin';
            await loadAdminRegistrations({ rerenderAfter: false });
            showToast('Đăng nhập Quản trị thành công!');
            renderAll();
        } catch (err) {
            appState.modal = { type: 'login', error: err.message || 'Đăng nhập thất bại.' };
            renderModal();
        }
        return;
    }

    if (!appState.isAdmin) return;

    if (form.id === 'admin-add-registration-form') {
        const fd = new FormData(form);
        try {
            setSaveStatus('Đang thêm...');
            await store.submitRegistration({
                full_name: fd.get('full_name'),
                display_name: fd.get('display_name'),
                skill_level: fd.get('skill_level')
            }, 'approved');
            await loadAdminRegistrations({ rerenderAfter: false });
            setSaveStatus('Đã lưu ✓');
            showToast('Đã thêm người chơi vào danh sách.');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message || 'Không thể thêm người chơi.', true);
        }
        return;
    }

    if (form.id === 'admin-edit-registration-form') {
        const regId = form.dataset.regId;
        const fd = new FormData(form);
        try {
            const prevRegs = [...(appState.adminState.registrations || [])];
            const clean = sanitizeRegistrationPayload({
                full_name: fd.get('full_name'),
                display_name: fd.get('display_name'),
                skill_level: fd.get('skill_level')
            });
            const nextStatus = fd.get('status') === 'pending' ? 'pending' : 'approved';
            setSaveStatus('Đang lưu...');
            const res = await store.updateRegistration(regId, {
                full_name: clean.full_name,
                display_name: clean.display_name,
                skill_level: clean.skill_level,
                status: nextStatus
            });
            const nextRegs = res?.rows || [];
            appState.adminState.registrations = nextRegs;
            const { teamPairs: syncedPairs, changed } = syncTeamPairsWithRegistrationChange(
                appState.data?.teamPairs || [],
                prevRegs,
                nextRegs,
                regId
            );
            if (changed && appState.data?.teams) {
                appState.data = await store.saveAllRoster(appState.data.teams, syncedPairs);
            }
            appState.modal = null;
            renderModal();
            setSaveStatus('Đã lưu ✓');
            showToast(changed ? 'Đã cập nhật thông tin & tên thi đấu cho toàn giải.' : 'Đã cập nhật thông tin & trình độ người chơi.');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message || 'Không thể cập nhật thông tin.', true);
        }
        return;
    }

    if (form.id === 'admin-match-meta-form' || form.classList.contains('admin-match-meta-form')) {
        const matchId = form.dataset.matchId;
        const fd = new FormData(form);
        const rawDate = String(fd.get('scheduled_date') || '').trim();
        if (rawDate && !parseDateToISO(rawDate)) {
            showToast('Ngày thi đấu không hợp lệ. Vui lòng nhập theo dạng dd/mm/yyyy (VD: 02/12/2026).', true);
            return;
        }
        const combinedSched = combineScheduleValue(rawDate, fd.get('scheduled_time'));
        try {
            setSaveStatus('Đang lưu...');
            appState.data = await store.updateTeamMatch(matchId, {
                status: String(fd.get('status') || 'upcoming'),
                court: String(fd.get('court') || '').trim(),
                scheduled_time: combinedSched,
                note: String(fd.get('note') || '').trim()
            });
            setSaveStatus('Đã lưu ✓');
            showToast('Đã cập nhật trạng thái, ngày giờ & sân!');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi lưu!', true);
            showToast(err.message, true);
        }
        return;
    }

    if (form.id === 'admin-resize-roster-form') {
        const fd = new FormData(form);
        const targetTeams = Math.max(2, Math.min(16, Number(fd.get('teamCount')) || 4));
        const targetLevels = Math.max(1, Math.min(8, Number(fd.get('levelsCount')) || 3));

        const currentTeamsCount = appState.data.teams.length;
        const currentLevelsCount = normalizeConfig(appState.data.tournament?.config).levelsCount;

        if (targetTeams < currentTeamsCount || targetLevels < currentLevelsCount) {
            const ok = await showConfirmDialog({
                title: 'Giảm số đội hoặc số cặp?',
                message: 'Dữ liệu của các đội/cặp bị dư và các trận liên quan sẽ bị xóa.',
                confirmLabel: 'Tiếp tục'
            });
            if (!ok) return;
        }

        try {
            const { draftTeams, draftPairs } = collectRosterDraftFromDom();
            const duplicates = findDuplicateRosterPlayers(draftPairs);
            if (duplicates.length > 0) {
                const d = duplicates[0];
                showToast(`Người chơi "${d.name}" bị chọn trùng ở ${d.slots.join(', ')}. Hãy xử lý trước khi áp dụng.`, true);
                return;
            }
            setSaveStatus('Đang cập nhật quy mô...');
            const currentCfg = normalizeConfig(appState.data.tournament?.config);
            const nextLevelNames = Array.from({ length: targetLevels }, (_, idx) => currentCfg.levelNames[idx] || `Level ${idx + 1}`);

            await store.updateTournament({
                config: {
                    ...currentCfg,
                    levelsCount: targetLevels,
                    levelNames: nextLevelNames
                }
            });

            const { teams: nextTeams, teamPairs: nextPairs } = buildResizedRoster(
                draftTeams,
                draftPairs,
                targetTeams,
                targetLevels,
                appState.data.tournament.id
            );

            const keepTeamIds = new Set(nextTeams.map((t) => t.id));
            const keepPairIds = new Set(nextPairs.map((p) => p.id));
            const removedTeamIds = appState.data.teams.filter((t) => !keepTeamIds.has(t.id)).map((t) => t.id);
            const removedPairIds = appState.data.teamPairs.filter((p) => !keepPairIds.has(p.id)).map((p) => p.id);

            appState.data = await store.saveAllRoster(nextTeams, nextPairs, removedTeamIds, removedPairIds);
            setSaveStatus('Đã lưu ✓');
            if (targetTeams !== currentTeamsCount) {
                showToast(`Đã đổi thành ${targetTeams} đội × ${targetLevels} cặp/đội. Hãy sang tab Lịch Thi Đấu để sinh lại lịch vòng tròn.`);
            } else {
                showToast(`Đã cập nhật quy mô: ${targetTeams} đội × ${targetLevels} cặp/đội.`);
            }
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message, true);
        }
        return;
    }

    if (form.id === 'admin-generate-rr-form') {
        const fd = new FormData(form);
        const doubleRR = fd.get('doubleRoundRobin') === 'on';
        const rawOrderA = String(fd.get('levelOrderA') || '').trim();
        const rawOrderB = String(fd.get('levelOrderB') || 'same').trim();
        const hasExistingRr = appState.data.teamMatches.some((tm) => (tm.stage || 'round_robin') === 'round_robin');

        if (hasExistingRr) {
            const ok = await showConfirmDialog({
                title: 'Tạo lại lịch vòng tròn?',
                message: 'Toàn bộ lịch và tỉ số vòng tròn hiện tại sẽ bị thay thế (trận Chung kết / Playoff giữ nguyên).',
                confirmLabel: 'Tạo lịch mới'
            });
            if (!ok) return;
        }

        try {
            setSaveStatus('Đang tạo lịch...');
            const config = normalizeConfig(appState.data.tournament?.config);
            const levelOrderA = normalizeLevelOrder(rawOrderA || config.levelOrder, config.levelsCount);
            const levelOrderB = (!rawOrderB || rawOrderB === 'same')
                ? [...levelOrderA]
                : normalizeLevelOrder(rawOrderB, config.levelsCount);

            await store.updateTournament({
                config: {
                    ...config,
                    doubleRoundRobin: doubleRR,
                    levelOrder: levelOrderA,
                    levelOrderB
                }
            });

            const { teamMatches, subMatches } = generateRoundRobinSchedule(
                appState.data.teams,
                appState.data.teamPairs,
                {
                    doubleRoundRobin: doubleRR,
                    levelsCount: config.levelsCount,
                    levelOrderA,
                    levelOrderB,
                    tournamentId: appState.data.tournament.id
                }
            );

            appState.data = await store.replaceRoundRobinSchedule(teamMatches, subMatches);
            setSaveStatus('Đã lưu ✓');
            showToast(`Đã tạo ${teamMatches.length} cuộc đối đầu vòng tròn!`);
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message, true);
        }
        return;
    }

    if (form.id === 'admin-add-match-form') {
        const fd = new FormData(form);
        const rawSchedDate = String(fd.get('scheduled_date') || '').trim();
        if (rawSchedDate && !parseDateToISO(rawSchedDate)) {
            showToast('Ngày thi đấu không hợp lệ. Vui lòng nhập theo dạng dd/mm/yyyy (VD: 02/12/2026).', true);
            return;
        }
        const matchMode = String(fd.get('match_mode') || appState.adminState.addMatchMode || 'team');

        if (matchMode === 'training') {
            let pA1 = String(fd.get('train_a_p1') || '').trim();
            let pA2 = String(fd.get('train_a_p2') || '').trim();
            let pB1 = String(fd.get('train_b_p1') || '').trim();
            let pB2 = String(fd.get('train_b_p2') || '').trim();
            if (!pA1 && pA2) {
                pA1 = pA2;
                pA2 = '';
            }
            if (!pB1 && pB2) {
                pB1 = pB2;
                pB2 = '';
            }
            if (!pA1 || !pB1) {
                showToast('Vui lòng chọn ít nhất 1 người chơi cho mỗi đội.', true);
                return;
            }
            const picked = [pA1, pA2, pB1, pB2].filter(Boolean);
            const seenKeys = new Set();
            for (const name of picked) {
                const key = name.toLowerCase();
                if (seenKeys.has(key)) {
                    showToast(`Người chơi "${name}" đang bị chọn trùng ở 2 vị trí.`, true);
                    return;
                }
                seenKeys.add(key);
            }

            try {
                setSaveStatus('Đang thêm trận đấu tập...');
                const roundNumber = appState.data.teamMatches.reduce((max, m) => Math.max(max, m.round_number || 1), 0) + 1;
                const sortOrder = appState.data.teamMatches.reduce((max, m) => Math.max(max, m.sort_order || 1), 0) + 1;
                const tmId = `tm_training_${Date.now().toString(36)}`;
                const rawBestOf = String(fd.get('training_bestof') || 'default');
                const customBestOf = rawBestOf === 'default' ? null : Number(rawBestOf);

                const newMatch = {
                    id: tmId,
                    tournament_id: appState.data.tournament.id,
                    round_number: roundNumber,
                    round_name: String(fd.get('round_name') || 'Đấu tập').trim() || 'Đấu tập',
                    stage: 'playoff',
                    team_a_id: null,
                    team_b_id: null,
                    court: String(fd.get('court') || '').trim(),
                    scheduled_time: combineScheduleValue(fd.get('scheduled_date'), fd.get('scheduled_time')),
                    status: 'upcoming',
                    sort_order: sortOrder,
                    note: ''
                };

                const trainingSub = buildTrainingMatchSubMatch(tmId, {
                    pairAPlayer1: pA1,
                    pairAPlayer2: pA2,
                    pairBPlayer1: pB1,
                    pairBPlayer2: pB2,
                    bestOf: customBestOf
                });

                appState.data = await store.createTeamMatch(newMatch, [trainingSub]);
                setSaveStatus('Đã lưu ✓');
                showToast('Đã thêm trận Training (Đấu tập) mới!');
                renderAll();
            } catch (err) {
                setSaveStatus('Lỗi!', true);
                showToast(err.message, true);
            }
            return;
        }

        const teamAId = String(fd.get('team_a_id') || '');
        const teamBId = String(fd.get('team_b_id') || '');
        if (!teamAId || !teamBId || teamAId === teamBId) {
            showToast('Vui lòng chọn 2 đội khác nhau.', true);
            return;
        }

        try {
            setSaveStatus('Đang thêm trận...');
            const config = normalizeConfig(appState.data.tournament?.config);
            const rawOrderA = String(fd.get('levelOrderA') || '').trim();
            const rawOrderB = String(fd.get('levelOrderB') || 'same').trim();
            const levelOrderA = normalizeLevelOrder(rawOrderA || config.levelOrder, config.levelsCount);
            const levelOrderB = (!rawOrderB || rawOrderB === 'same')
                ? [...levelOrderA]
                : normalizeLevelOrder(rawOrderB, config.levelsCount);

            const stage = String(fd.get('stage') || 'playoff');
            const roundNumber = appState.data.teamMatches.reduce((max, m) => Math.max(max, m.round_number || 1), 0) + 1;
            const sortOrder = appState.data.teamMatches.reduce((max, m) => Math.max(max, m.sort_order || 1), 0) + 1;
            const tmId = `tm_${stage}_${Date.now().toString(36)}`;

            const newMatch = {
                id: tmId,
                tournament_id: appState.data.tournament.id,
                round_number: roundNumber,
                round_name: String(fd.get('round_name') || 'Playoff').trim(),
                stage,
                team_a_id: teamAId,
                team_b_id: teamBId,
                court: String(fd.get('court') || '').trim(),
                scheduled_time: combineScheduleValue(fd.get('scheduled_date'), fd.get('scheduled_time')),
                status: 'upcoming',
                sort_order: sortOrder,
                note: ''
            };

            const pairLookup = new Map(appState.data.teamPairs.map((p) => [`${p.team_id}:${p.level_index}`, p.id]));
            const newSubs = buildTeamMatchSubMatches(tmId, teamAId, teamBId, pairLookup, {
                levelsCount: config.levelsCount,
                levelOrderA,
                levelOrderB
            });

            appState.data = await store.createTeamMatch(newMatch, newSubs);
            setSaveStatus('Đã lưu ✓');
            showToast('Đã thêm cuộc đối đầu mới!');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message, true);
        }
        return;
    }

    if (form.id === 'admin-settings-form') {
        const fd = new FormData(form);
        const currentCfg = normalizeConfig(appState.data.tournament?.config);
        const levelNames = currentCfg.levelNames.map((old, idx) => {
            const val = String(fd.get(`levelName_${idx}`) || '').trim();
            return val || `Level ${idx + 1}`;
        });

        try {
            setSaveStatus('Đang lưu...');
            appState.data = await store.updateTournament({
                name: String(fd.get('name') || '').trim() || appState.data.tournament.name,
                subtitle: String(fd.get('subtitle') || '').trim(),
                status: String(fd.get('status') || 'live'),
                config: {
                    ...currentCfg,
                    bestOf: Number(fd.get('bestOf')) || 3,
                    pointsPerSet: Math.max(1, Number(fd.get('pointsPerSet')) || 11),
                    pointCap: fd.get('pointCap') !== null && fd.get('pointCap') !== '' ? Math.max(0, Number(fd.get('pointCap'))) : 15,
                    switchCourtAtPoint: fd.get('switchCourtAtPoint') !== null && fd.get('switchCourtAtPoint') !== '' ? Math.max(0, Number(fd.get('switchCourtAtPoint'))) : 6,
                    pointsPerWin: fd.get('pointsPerWin') !== null && fd.get('pointsPerWin') !== '' ? Math.max(1, Math.min(20, Math.floor(Number(fd.get('pointsPerWin')) || 3))) : (currentCfg.pointsPerWin || 3),
                    winByTwo: fd.get('winByTwo') === 'on',
                    awardsVisibility: String(fd.get('awardsVisibility') || currentCfg.awardsVisibility || 'public'),
                    awardsTopLimit: fd.has('awardsTopLimit') ? Number(fd.get('awardsTopLimit')) : currentCfg.awardsTopLimit,
                    levelNames
                }
            });
            setSaveStatus('Đã lưu ✓');
            showToast('Đã lưu cài đặt giải đấu!');
            renderAll();
        } catch (err) {
            setSaveStatus('Lỗi!', true);
            showToast(err.message, true);
        }
    }
});

document.addEventListener('input', (event) => {
    const dateInput = event.target?.closest?.('[data-vn-date-input="true"]');
    if (!dateInput) return;
    if (event.inputType && event.inputType.startsWith('delete')) return;
    const raw = String(dateInput.value || '');
    // Only auto-insert slashes when typing plain digits without manual separators
    if (/^\d+$/.test(raw.replace(/\//g, ''))) {
        const digits = raw.replace(/\D/g, '').slice(0, 8);
        let formatted = digits;
        if (digits.length > 4) {
            formatted = `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
        } else if (digits.length > 2) {
            formatted = `${digits.slice(0, 2)}/${digits.slice(2)}`;
        }
        if (formatted !== raw) {
            dateInput.value = formatted;
        }
    }
});

document.addEventListener('focusout', (event) => {
    const dateInput = event.target?.closest?.('[data-vn-date-input="true"]');
    if (dateInput) {
        const iso = parseDateToISO(dateInput.value);
        if (iso) {
            dateInput.value = formatDateToDDMMYYYY(iso);
            const nativePicker = dateInput.closest('.vn-date-field')?.querySelector('.vn-date-picker-native');
            if (nativePicker) nativePicker.value = iso;
        }
    }
    if (deferredRender) {
        setTimeout(() => {
            if (deferredRender && !isEditingScoreInput()) {
                deferredRender = false;
                renderAll();
            }
        }, 0);
    }
});

document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && appState.modal) {
        if (appState.modal.type === 'confirm') {
            resolveConfirmModal(false);
            return;
        }
        appState.modal = null;
        renderModal();
        return;
    }
    const roleBtn = event.target?.closest?.('[role="button"][data-action]');
    if (roleBtn && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        handleAction(roleBtn.dataset.action, roleBtn, event);
    }
});

let activeCourtDrag = null;

function commitCourtZoneDrop(sourceInfo, targetZoneEl) {
    if (!appState.isAdmin || !appState.data || !sourceInfo || !targetZoneEl) return;
    const subId = targetZoneEl.dataset.subId;
    const setIdx = Number(targetZoneEl.dataset.setIdx);
    const targetSlot = targetZoneEl.dataset.slot;
    if (!subId || subId !== sourceInfo.subId || setIdx !== sourceInfo.setIdx || !targetSlot || targetSlot === sourceInfo.slot) {
        return;
    }
    const sm = appState.data.subMatches.find((x) => x.id === subId);
    if (!sm) return;
    const { pairA, pairB } = getSubMatchPairObjects(sm);
    const cur = getSetRallyState(subId, setIdx, pairA, pairB);
    const nextRally = applyCourtDragDrop(cur, sourceInfo.slot, targetSlot, pairA, pairB);
    setSetRallyState(subId, setIdx, nextRally);
    renderAll();
}

function clearCourtDragHighlights() {
    document.querySelectorAll('.court-zone.is-dragging, .court-zone.is-drop-target').forEach((el) => {
        el.classList.remove('is-dragging', 'is-drop-target');
    });
}

document.addEventListener('dragstart', (event) => {
    const zone = event.target?.closest?.('.court-zone[data-court-zone]');
    if (!zone || !appState.isAdmin) return;
    activeCourtDrag = {
        subId: zone.dataset.subId,
        setIdx: Number(zone.dataset.setIdx),
        slot: zone.dataset.slot,
        side: zone.dataset.side
    };
    zone.classList.add('is-dragging');
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        try {
            event.dataTransfer.setData('text/plain', zone.dataset.slot || '');
        } catch {}
    }
});

document.addEventListener('dragover', (event) => {
    if (!activeCourtDrag) return;
    const zone = event.target?.closest?.('.court-zone[data-court-zone]');
    if (!zone) return;
    if (zone.dataset.subId === activeCourtDrag.subId && Number(zone.dataset.setIdx) === activeCourtDrag.setIdx && zone.dataset.slot !== activeCourtDrag.slot) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        document.querySelectorAll('.court-zone.is-drop-target').forEach((el) => {
            if (el !== zone) el.classList.remove('is-drop-target');
        });
        zone.classList.add('is-drop-target');
    }
});

document.addEventListener('dragleave', (event) => {
    const zone = event.target?.closest?.('.court-zone[data-court-zone]');
    if (zone && !zone.contains(event.relatedTarget)) {
        zone.classList.remove('is-drop-target');
    }
});

document.addEventListener('drop', (event) => {
    if (!activeCourtDrag) return;
    const zone = event.target?.closest?.('.court-zone[data-court-zone]');
    const src = activeCourtDrag;
    activeCourtDrag = null;
    clearCourtDragHighlights();
    if (!zone) return;
    event.preventDefault();
    commitCourtZoneDrop(src, zone);
});

document.addEventListener('dragend', () => {
    activeCourtDrag = null;
    clearCourtDragHighlights();
});

document.addEventListener('touchstart', (event) => {
    const handle = event.target?.closest?.('.court-zone-drag-handle');
    if (!handle || !appState.isAdmin) return;
    const zone = handle.closest('.court-zone[data-court-zone]');
    if (!zone) return;
    activeCourtDrag = {
        subId: zone.dataset.subId,
        setIdx: Number(zone.dataset.setIdx),
        slot: zone.dataset.slot,
        side: zone.dataset.side,
        isTouch: true
    };
    zone.classList.add('is-dragging');
}, { passive: true });

document.addEventListener('touchmove', (event) => {
    if (!activeCourtDrag?.isTouch) return;
    const touch = event.touches?.[0];
    if (!touch) return;
    const elUnder = document.elementFromPoint(touch.clientX, touch.clientY);
    const zone = elUnder?.closest?.('.court-zone[data-court-zone]');
    document.querySelectorAll('.court-zone.is-drop-target').forEach((el) => {
        if (el !== zone) el.classList.remove('is-drop-target');
    });
    if (zone && zone.dataset.subId === activeCourtDrag.subId && Number(zone.dataset.setIdx) === activeCourtDrag.setIdx && zone.dataset.slot !== activeCourtDrag.slot) {
        zone.classList.add('is-drop-target');
    }
}, { passive: true });

document.addEventListener('touchend', (event) => {
    if (!activeCourtDrag?.isTouch) return;
    const src = activeCourtDrag;
    activeCourtDrag = null;
    const touch = event.changedTouches?.[0];
    const elUnder = touch ? document.elementFromPoint(touch.clientX, touch.clientY) : null;
    const zone = elUnder?.closest?.('.court-zone[data-court-zone]');
    clearCourtDragHighlights();
    if (zone) {
        commitCourtZoneDrop(src, zone);
    }
});

if (typeof window !== 'undefined') {
    window.addEventListener('resize', () => {
        syncMobileHeaderHeight();
    }, { passive: true });

    const handleRouteChange = () => {
        if (isRegisterPageMode()) {
            renderAll();
            return;
        }
        const route = parseTabFromHash();
        appState.activeTab = route.tab;
        appState.adminState.subtab = route.adminSubtab;
        appState.tvMode = Boolean(route.tvMode);
        appState.tvCourtId = route.tvCourtId || null;
        if (route.controllerMatchId !== null && route.controllerMatchId !== undefined) {
            appState.adminState.liveController.open = true;
            if (route.controllerMatchId) appState.adminState.liveController.teamMatchId = route.controllerMatchId;
        }
        renderAll();
    };

    window.addEventListener('hashchange', handleRouteChange);
    window.addEventListener('popstate', handleRouteChange);
}

async function bootstrap() {
    renderMainContent();
    try {
        await store.init();
        const auth = await store.getAuthState();
        appState.isAdmin = auth.isAdmin;
        appState.adminEmail = auth.email;
        appState.data = await store.fetchState();
        try {
            const arcRes = await store.fetchArchives();
            appState.adminState.archives = arcRes.rows || [];
            appState.adminState.archivesTableMissing = Boolean(arcRes.tableMissing);
        } catch {
            // non-fatal if archives table not created yet
        }
        if (appState.isAdmin) {
            await loadAdminRegistrations({ rerenderAfter: false });
        }
        appState.loading = false;

        store.onAuthChange(async (isAdmin, info) => {
            appState.isAdmin = isAdmin;
            appState.adminEmail = info?.email || null;
            if (isAdmin) {
                await loadAdminRegistrations({ rerenderAfter: false });
            } else {
                appState.adminState.registrations = [];
                appState.adminState.registrationsTableMissing = false;
            }
            renderAll();
        });

        store.subscribe((freshData) => {
            // Preserve local pending sub-match edits if admin is mid-click
            if (pendingSubSaves.size > 0 && appState.data?.subMatches) {
                const pendingIds = new Set(pendingSubSaves.keys());
                const localMap = new Map(appState.data.subMatches.map((s) => [s.id, s]));
                freshData.subMatches = freshData.subMatches.map((s) => (pendingIds.has(s.id) && localMap.has(s.id) ? localMap.get(s.id) : s));
            }
            appState.data = freshData;
            if (isEditingScoreInput()) {
                deferredRender = true;
                return;
            }
            renderAll();
        });
    } catch (err) {
        appState.loading = false;
        appState.error = err.message || 'Không thể khởi động ứng dụng.';
    }
    renderAll();
}

bootstrap();
