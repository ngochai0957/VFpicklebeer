import {
    SKILL_LEVEL_OPTIONS,
    anonymizeAwardsLeaderboards,
    calculatePairLeaderboard,
    calculatePairStats,
    calculatePlayerLeaderboard,
    calculateStandings,
    escapeHtml,
    evaluateSubMatch,
    evaluateTeamMatch,
    formatMatchDuration,
    formatScheduleRaw,
    getSubMatchDisplayOrder,
    getSubMatchStatusRank,
    getTeamMatchCourts,
    isTrainingTeamMatch,
    normalizeConfig,
    normalizeSetPlayerStats,
    normalizeSetRallyLogs,
    resolveSubMatchDivisionLabel,
    resolveSubMatchPairPlayers,
    resolveSubMatchSchedule,
    resolveTeamMatchDisplaySides,
    summarizeSetRallyLog
} from './tournament-engine.js';

function formatSigned(num) {
    if (num > 0) return `+${num}`;
    return String(num);
}

function getStatusBadgeHtml(status) {
    if (status === 'live') {
        return `<span class="tag tag-status-live"><span class="pulse-dot"></span>LIVE</span>`;
    }
    if (status === 'completed') {
        return `<span class="tag tag-status-completed">Hoàn thành</span>`;
    }
    return `<span class="tag tag-status-upcoming">Sắp đấu</span>`;
}

function normalizeQuery(str) {
    return String(str || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();
}

function buildPpaPairRowHtml({
    sideKey,
    pairLabel,
    playersText,
    team,
    ev,
    setCount,
    isSubLive,
    isSubCompleted,
    hasScoreGrid
}) {
    const pointKey = sideKey === 'A' ? 'a' : 'b';
    const isRowWinner = ev.winner === sideKey;
    const isRowLoser = Boolean(ev.winner && ev.winner !== sideKey);
    const sets = ev.sets || [];

    const winnerBadgeHtml = isRowWinner
        ? '<span class="ppa-winner-badge" title="Thắng cặp đấu">&#10003; WINNER</span>'
        : '';

    const playerLines = String(playersText || '')
        .split(/\s*\/\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
    const playersLinesHtml = (playerLines.length > 0 ? playerLines : [pairLabel])
        .map((name) => `<span class="ppa-player-line" title="${escapeHtml(name)}">${escapeHtml(name)}</span>`)
        .join('');

    const identityHtml = `
        <div class="ppa-pair-info">
            <div class="ppa-pair-seed-col">
                <span class="ppa-pair-seed" style="color:${escapeHtml(team.color)}">${escapeHtml(pairLabel)}</span>
                ${winnerBadgeHtml}
            </div>
            <div class="ppa-pair-names">
                ${playersLinesHtml}
            </div>
        </div>
    `;

    if (!hasScoreGrid) {
        return `
            <div class="ppa-pair-row compact">
                ${identityHtml}
            </div>
        `;
    }

    const setCellsHtml = Array.from({ length: setCount }, (_, idx) => {
        const s = sets[idx];
        const isSetActive = Boolean(
            s && (s.a > 0 || s.b > 0 || idx === 0 || (isSubLive && idx === sets.length - 1))
        );
        if (!isSetActive) {
            return '<div class="ppa-set-cell empty tabular">&mdash;</div>';
        }
        const isCurrentLiveSet = isSubLive && idx === sets.length - 1 && !s.winner;
        const isSetWin = s.winner === sideKey;
        const cellCls = isCurrentLiveSet
            ? 'live'
            : (isSetWin && !isSubCompleted ? 'set-win' : (isSetWin ? 'won' : ''));
        return `<div class="ppa-set-cell ${cellCls} tabular">${s[pointKey]}</div>`;
    }).join('');

    return `
        <div class="ppa-pair-row ${isRowWinner ? 'is-winner' : ''} ${isRowLoser ? 'is-loser' : ''}" style="--sets:${setCount};">
            ${identityHtml}
            ${setCellsHtml}
        </div>
    `;
}

export function renderTeamMatchCard(tm, context, isAdmin = false, options = {}) {
    const { teamsMap, pairsMap, subMatches, config } = context;
    const { isTraining, teamA, teamB } = resolveTeamMatchDisplaySides(tm, teamsMap, subMatches);
    if (!teamA || !teamB) return '';

    const evalTm = evaluateTeamMatch(tm, subMatches, config);
    const isLive = evalTm.effectiveStatus === 'live';
    const liveOnly = Boolean(options.liveOnly);

    const hasManualOrder = evalTm.subMatches.some((sm) => getSubMatchDisplayOrder(sm) !== null);
    const orderedSubs = hasManualOrder
        ? evalTm.subMatches
        : [...evalTm.subMatches].sort(
            (a, b) => getSubMatchStatusRank(a.eval.effectiveStatus) - getSubMatchStatusRank(b.eval.effectiveStatus)
                || (a.level_index ?? 0) - (b.level_index ?? 0)
        );

    const visibleSubs = orderedSubs.filter((sm) => {
        const st = sm.eval.effectiveStatus;
        if (liveOnly) {
            return st === 'live' || st === 'ready';
        }
        // In an active LIVE Team Match card, hide unstarted ('upcoming' / Chưa đấu) pairs
        if (isLive) {
            return st !== 'upcoming';
        }
        return true;
    });

    const matchCourts = getTeamMatchCourts(visibleSubs.length > 0 ? visibleSubs : evalTm.subMatches, tm);
    const isMultiCourt = matchCourts.length > 1;
    const headerCourtText = matchCourts.map((c) => (String(c).length > 30 ? `${String(c).slice(0, 30)}…` : c)).join(' · ');
    const headerSchedText = formatScheduleRaw(tm.scheduled_time);

    const allPairs = Array.from(pairsMap.values());
    const rowsHtml = visibleSubs.map((sm) => {
        const subLvl = Number(sm.level_index) || 1;
        const isTrainingSub = isTraining || sm?.format_override?.matchMode === 'training';
        const rawPairA = !isTrainingSub
            ? (allPairs.find((p) => p.team_id === tm.team_a_id && Number(p.level_index) === subLvl) || (sm.pair_a_id ? pairsMap.get(sm.pair_a_id) : null))
            : null;
        const rawPairB = !isTrainingSub
            ? (allPairs.find((p) => p.team_id === tm.team_b_id && Number(p.level_index) === subLvl) || (sm.pair_b_id ? pairsMap.get(sm.pair_b_id) : null))
            : null;
        const pairA = resolveSubMatchPairPlayers(sm, rawPairA, 'a');
        const pairB = resolveSubMatchPairPlayers(sm, rawPairB, 'b');
        const levelLabel = isTrainingSub ? 'Đấu tập' : (config.levelNames[subLvl - 1] || `Level ${subLvl}`);
        const ev = sm.eval;
        const st = ev.effectiveStatus;
        const isSubLive = st === 'live';
        const isSubReady = st === 'ready';
        const isSubUpcoming = st === 'upcoming';
        const isSubCompleted = Boolean(ev.winner || st === 'completed');
        const boLabel = `Bo${ev.effectiveConfig.bestOf || 3}`;

        const sched = resolveSubMatchSchedule(sm, tm);
        const subMetaParts = [];
        if (isMultiCourt || sched.hasCustomCourt) {
            if (sched.court) subMetaParts.push(sched.court);
        }
        if (sched.hasCustomTime && sched.time) {
            subMetaParts.push(sched.time);
        }
        const subSchedulePillHtml = subMetaParts.length > 0
            ? `<span class="ppa-court-pill">${escapeHtml(subMetaParts.join(' · '))}</span>`
            : '';

        const pairALabel = pairA?.pair_label || `${teamA.code}${sm.level_index}`;
        const pairBLabel = pairB?.pair_label || `${teamB.code}${sm.level_index}`;
        const pairAText = pairA
            ? `${pairA.player_1 || ''}${pairA.player_2 ? ` / ${pairA.player_2}` : ''}`.trim()
            : pairALabel;
        const pairBText = pairB
            ? `${pairB.player_1 || ''}${pairB.player_2 ? ` / ${pairB.player_2}` : ''}`.trim()
            : pairBLabel;
        const lvlTier = Math.max(1, Math.min(4, Number(sm.level_index) || 1));

        if (isSubReady || isSubUpcoming) {
            const stateBadge = isSubReady
                ? '<span class="ppa-status-pill ready">⏳ Sắp đấu</span>'
                : '<span class="ppa-status-pill upcoming">Chưa đấu</span>';
            const rowA = buildPpaPairRowHtml({
                sideKey: 'A',
                pairLabel: pairALabel,
                playersText: pairAText,
                team: teamA,
                ev,
                setCount: 0,
                isSubLive: false,
                isSubCompleted: false,
                hasScoreGrid: false
            });
            const rowB = buildPpaPairRowHtml({
                sideKey: 'B',
                pairLabel: pairBLabel,
                playersText: pairBText,
                team: teamB,
                ev,
                setCount: 0,
                isSubLive: false,
                isSubCompleted: false,
                hasScoreGrid: false
            });
            return `
                <div class="ppa-sub-card ${isSubReady ? 'is-ready' : 'is-upcoming'} lv-${lvlTier}">
                    <div class="ppa-sub-head">
                        <span class="ppa-sub-division"><span class="ppa-level-chip lv-${lvlTier}">${escapeHtml(levelLabel)}</span></span>
                        <div class="ppa-sub-meta">
                            ${subSchedulePillHtml}
                            <span class="ppa-bo-tag">${boLabel}</span>
                            ${stateBadge}
                        </div>
                    </div>
                    <div class="ppa-sub-body">
                        ${rowA}
                        ${rowB}
                    </div>
                </div>
            `;
        }

        const sets = ev.sets || [];
        const setCount = Math.max(ev.effectiveConfig.bestOf || 1, sets.length);
        const firstLiveSetIdx = isSubLive ? sets.findIndex((s) => !s?.winner) : -1;
        const setHeadersHtml = Array.from({ length: setCount }, (_, i) => {
            const setObj = sets[i];
            const cls = setObj?.winner
                ? 'is-done'
                : (isSubLive && i === firstLiveSetIdx ? 'is-live' : 'is-wait');
            return `<div class="ppa-col-th ${cls}">Set ${i + 1}</div>`;
        }).join('');
        const statusBadge = isSubLive
            ? '<span class="ppa-status-pill live"><span class="pulse-dot"></span>LIVE</span>'
            : '<span class="ppa-status-pill final">FINAL</span>';

        const rallyLogs = normalizeSetRallyLogs(sm.format_override?.setRallyLogs, Math.max(1, sets.length));
        const totalLogs = rallyLogs.reduce((sum, arr) => sum + arr.length, 0);
        const setStats = normalizeSetPlayerStats(sm.format_override?.setPlayerStats, Math.max(1, sets.length));
        const hasRecordedStats = setStats.some((row) => ['a1', 'a2', 'b1', 'b2'].some((k) => row[k].points > 0 || row[k].errors > 0));
        const detailBtnHtml = (totalLogs > 0 || hasRecordedStats)
            ? `<button type="button" class="ppa-detail-btn" data-action="view-set-history" data-sub-id="${escapeHtml(sm.id)}" data-set-idx="0" title="Xem chi tiết diễn biến từng lượt thi đấu">Chi tiết${totalLogs > 0 ? ` (${totalLogs})` : ''}</button>`
            : '';

        const rowA = buildPpaPairRowHtml({
            sideKey: 'A',
            pairLabel: pairALabel,
            playersText: pairAText,
            team: teamA,
            ev,
            setCount,
            isSubLive,
            isSubCompleted,
            hasScoreGrid: true
        });
        const rowB = buildPpaPairRowHtml({
            sideKey: 'B',
            pairLabel: pairBLabel,
            playersText: pairBText,
            team: teamB,
            ev,
            setCount,
            isSubLive,
            isSubCompleted,
            hasScoreGrid: true
        });

        return `
            <div class="ppa-sub-card ${isSubLive ? 'is-live' : ''} ${isSubCompleted ? 'is-completed' : ''} lv-${lvlTier}">
                <div class="ppa-sub-head">
                    <span class="ppa-sub-division"><span class="ppa-level-chip lv-${lvlTier}">${escapeHtml(levelLabel)}</span></span>
                    <div class="ppa-sub-meta">
                        ${subSchedulePillHtml}
                        <span class="ppa-bo-tag">${boLabel}</span>
                        ${statusBadge}
                        ${detailBtnHtml}
                    </div>
                </div>
                <div class="ppa-grid-head" style="--sets:${setCount};">
                    <div class="ppa-col-th left">Cặp đấu</div>
                    ${setHeadersHtml}
                </div>
                <div class="ppa-sub-body">
                    ${rowA}
                    ${rowB}
                </div>
            </div>
        `;
    }).join('');

    const adminShortcut = (isAdmin && evalTm.effectiveStatus !== 'completed')
        ? `<button type="button" class="btn btn-amber btn-sm" data-action="admin-edit-match" data-match-id="${escapeHtml(tm.id)}">Cập nhật</button>`
        : '';

    const emptyRowsNotice = liveOnly
        ? '<div class="section-sub" style="padding:18px;text-align:center;">Chưa có cặp nào đang đấu (hãy bật <strong>Đang đấu LIVE</strong> hoặc <strong>Sắp đấu</strong> cho cặp trong Quản trị).</div>'
        : '<div class="section-sub" style="padding:16px;text-align:center;">Chưa có cặp đấu nào bắt đầu.</div>';

    const compactSummary = Boolean(options.compactSummary);
    const searchQuery = String(options.searchQuery || '').trim();

    const headScoreA = isTraining && evalTm.subMatches.length === 1 ? evalTm.setsWonA : evalTm.subWinsA;
    const headScoreB = isTraining && evalTm.subMatches.length === 1 ? evalTm.setsWonB : evalTm.subWinsB;
    const leadingA = evalTm.winner === 'A' || headScoreA > headScoreB;
    const leadingB = evalTm.winner === 'B' || headScoreB > headScoreA;
    const trailingA = evalTm.winner === 'B' || headScoreA < headScoreB;
    const trailingB = evalTm.winner === 'A' || headScoreB < headScoreA;
    const roundBadgeCls = isTraining ? 'tag-training' : (tm.stage === 'playoff' ? 'tag-playoff' : 'tag-round');

    const buildScoreboardRowsHtml = () => `
        <span class="sr-only">Tỉ số đội</span>
        <div class="tm-score-row ${evalTm.winner === 'A' ? 'winner' : ''}">
            <div class="tm-side">
                <span class="team-code-dot sm" style="background:${escapeHtml(teamA.color)}">${escapeHtml(teamA.code)}</span>
                <span class="tm-side-name" title="${escapeHtml(teamA.name)}">${escapeHtml(teamA.name)}</span>
                ${evalTm.winner === 'A' ? '<span class="tm-winner-tag">Thắng</span>' : ''}
            </div>
            <span class="tm-side-score tabular ${leadingA ? 'is-leading' : (trailingA ? 'is-trailing' : '')}">${headScoreA}</span>
        </div>
        <div class="tm-score-row ${evalTm.winner === 'B' ? 'winner' : ''}">
            <div class="tm-side">
                <span class="team-code-dot sm" style="background:${escapeHtml(teamB.color)}">${escapeHtml(teamB.code)}</span>
                <span class="tm-side-name" title="${escapeHtml(teamB.name)}">${escapeHtml(teamB.name)}</span>
                ${evalTm.winner === 'B' ? '<span class="tm-winner-tag">Thắng</span>' : ''}
            </div>
            <span class="tm-side-score tabular ${leadingB ? 'is-leading' : (trailingB ? 'is-trailing' : '')}">${headScoreB}</span>
        </div>
    `;

    if (compactSummary) {
        let matchedPlayersHtml = '';
        if (searchQuery) {
            const qNorm = normalizeQuery(searchQuery);
            const matchedNames = [];
            for (const sm of evalTm.subMatches) {
                const pA = resolveSubMatchPairPlayers(sm, sm.pair_a_id ? pairsMap.get(sm.pair_a_id) : null, 'a');
                const pB = resolveSubMatchPairPlayers(sm, sm.pair_b_id ? pairsMap.get(sm.pair_b_id) : null, 'b');
                for (const name of [pA?.player_1, pA?.player_2, pB?.player_1, pB?.player_2]) {
                    if (name && normalizeQuery(name).includes(qNorm) && !matchedNames.includes(name)) {
                        matchedNames.push(name);
                    }
                }
            }
            if (matchedNames.length > 0) {
                matchedPlayersHtml = `<div class="tm-matched-players"><strong>${escapeHtml(matchedNames.join(', '))}</strong></div>`;
            }
        }

        return `
            <article class="tm-card tm-card-compact ${isLive ? 'is-live' : ''}">
                <div class="tm-card-top">
                    <div class="tm-meta">
                        <span class="tag ${roundBadgeCls}">${escapeHtml(tm.round_name)}</span>
                        ${isTraining ? '<span class="tag tag-training-pill">Training</span>' : ''}
                        ${headerCourtText ? `<span>${escapeHtml(headerCourtText)}</span>` : ''}
                        ${headerSchedText ? `<span>· ${escapeHtml(headerSchedText)}</span>` : ''}
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;">
                        ${getStatusBadgeHtml(evalTm.effectiveStatus)}
                        ${adminShortcut}
                    </div>
                </div>

                <div class="tm-scoreboard-head is-clickable" role="button" tabindex="0" data-action="view-match-detail" data-match-id="${escapeHtml(tm.id)}" aria-label="Xem chi tiết trận ${escapeHtml(teamA.name)} gặp ${escapeHtml(teamB.name)}">
                    ${buildScoreboardRowsHtml()}
                </div>

                <div class="tm-summary-foot">
                    <div class="tm-summary-info">
                        ${matchedPlayersHtml}
                    </div>
                    <button type="button" class="tm-detail-trigger" data-action="view-match-detail" data-match-id="${escapeHtml(tm.id)}">
                        Xem chi tiết &rarr;
                    </button>
                </div>
                ${tm.note ? `<div class="section-sub" style="padding:8px 18px 10px;border-top:1px solid var(--line);">Ghi chú: ${escapeHtml(tm.note)}</div>` : ''}
            </article>
        `;
    }

    return `
        <article class="tm-card ${isLive ? 'is-live' : ''}">
            <div class="tm-card-top">
                <div class="tm-meta">
                    <span class="tag ${roundBadgeCls}">${escapeHtml(tm.round_name)}</span>
                    ${isTraining ? '<span class="tag tag-training-pill">Training</span>' : ''}
                    ${headerCourtText ? `<span>${escapeHtml(headerCourtText)}</span>` : ''}
                    ${headerSchedText ? `<span>· ${escapeHtml(headerSchedText)}</span>` : ''}
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                    ${getStatusBadgeHtml(evalTm.effectiveStatus)}
                    ${adminShortcut}
                </div>
            </div>

            <div class="tm-scoreboard-head">
                ${buildScoreboardRowsHtml()}
            </div>

            <div class="ppa-sub-list">
                ${rowsHtml || emptyRowsNotice}
            </div>
            ${tm.note ? `<div class="section-sub" style="padding:10px 20px 12px;border-top:1px solid var(--line);">Ghi chú: ${escapeHtml(tm.note)}</div>` : ''}
        </article>
    `;
}

export function renderLiveSpotlight(state, isAdmin, compact = true) {
    const config = normalizeConfig(state.tournament?.config);
    const teamsMap = new Map((state.teams || []).map((t) => [t.id, t]));
    const pairsMap = new Map((state.teamPairs || []).map((p) => [p.id, p]));
    const context = { teamsMap, pairsMap, subMatches: state.subMatches || [], config };

    const liveMatches = (state.teamMatches || []).filter((tm) => {
        const ev = evaluateTeamMatch(tm, state.subMatches, config);
        return ev.effectiveStatus === 'live';
    });

    if (liveMatches.length === 0) return '';

    if (!compact) {
        return `
            <section class="format-box">
                <div class="section-header">
                    <h2 class="section-title"><span class="pulse-dot"></span>Đang Thi Đấu Trực Tiếp (${liveMatches.length})</h2>
                    <span class="section-sub">Tỉ số từng set cập nhật trực tiếp</span>
                </div>
                <div class="matches-stack">
                    ${liveMatches.map((tm) => renderTeamMatchCard(tm, context, isAdmin, { liveOnly: true })).join('')}
                </div>
            </section>
        `;
    }

    const miniCardsHtml = liveMatches.map((tm) => {
        const { isTraining, teamA, teamB } = resolveTeamMatchDisplaySides(tm, teamsMap, state.subMatches);
        if (!teamA || !teamB) return '';
        const evalTm = evaluateTeamMatch(tm, state.subMatches, config);
        const scA = isTraining && evalTm.subMatches.length === 1 ? evalTm.setsWonA : evalTm.subWinsA;
        const scB = isTraining && evalTm.subMatches.length === 1 ? evalTm.setsWonB : evalTm.subWinsB;
        const leadingA = scA > scB;
        const leadingB = scB > scA;

        const actionBtn = isAdmin
            ? `<button type="button" class="link-btn" data-action="admin-edit-match" data-match-id="${escapeHtml(tm.id)}">Cập nhật &rarr;</button>`
            : `<button type="button" class="link-btn" data-action="view-match-detail" data-match-id="${escapeHtml(tm.id)}">Xem chi tiết &rarr;</button>`;

        const courtText = getTeamMatchCourts(evalTm.subMatches, tm).join(' · ');
        const schedText = formatScheduleRaw(tm.scheduled_time);

        return `
            <article class="live-mini-card">
                <div class="live-mini-top">
                    <span>${escapeHtml(tm.round_name)}${isTraining ? ' · Training' : ''}${courtText ? ` · ${escapeHtml(courtText)}` : ''}${schedText ? ` · ${escapeHtml(schedText)}` : ''}</span>
                    <span class="tag tag-status-live"><span class="pulse-dot"></span>LIVE</span>
                </div>
                <div class="live-mini-teams is-clickable" role="button" tabindex="0" data-action="view-match-detail" data-match-id="${escapeHtml(tm.id)}">
                    <div class="live-mini-row">
                        <div class="live-mini-team">
                            <span class="team-code-dot sm" style="background:${escapeHtml(teamA.color)}">${escapeHtml(teamA.code)}</span>
                            <span class="live-mini-team-name" title="${escapeHtml(teamA.name)}">${escapeHtml(teamA.name)}</span>
                        </div>
                        <span class="live-mini-side-score tabular ${leadingA ? 'is-leading' : ''}">${scA}</span>
                    </div>
                    <div class="live-mini-row">
                        <div class="live-mini-team">
                            <span class="team-code-dot sm" style="background:${escapeHtml(teamB.color)}">${escapeHtml(teamB.code)}</span>
                            <span class="live-mini-team-name" title="${escapeHtml(teamB.name)}">${escapeHtml(teamB.name)}</span>
                        </div>
                        <span class="live-mini-side-score tabular ${leadingB ? 'is-leading' : ''}">${scB}</span>
                    </div>
                </div>
                <div class="live-mini-subrow">
                    <div class="live-mini-actions">${actionBtn}</div>
                </div>
            </article>
        `;
    }).join('');

    return `
        <section class="format-box">
            <div class="section-header">
                <h2 class="section-title"><span class="pulse-dot"></span>Đang Thi Đấu Trực Tiếp</h2>
                <span class="section-sub">${liveMatches.length} sân đang diễn ra</span>
            </div>
            <div class="live-strip-grid">
                ${miniCardsHtml}
            </div>
        </section>
    `;
}

export function renderPlayoffSection(state, isAdmin = false) {
    const config = normalizeConfig(state.tournament?.config);
    const teamsMap = new Map((state.teams || []).map((t) => [t.id, t]));
    const pairsMap = new Map((state.teamPairs || []).map((p) => [p.id, p]));
    const playoffMatches = (state.teamMatches || []).filter(
        (tm) => tm.stage === 'playoff' && !isTrainingTeamMatch(tm, state.subMatches)
    );
    if (playoffMatches.length === 0) return '';

    return `
        <section class="section-block">
            <div class="section-header">
                <h2 class="section-title">Vòng Chung Kết &amp; Playoff</h2>
                <span class="section-sub">Các trận phân hạng trực tiếp</span>
            </div>
            <div class="matches-stack">
                ${playoffMatches.map((tm) => renderTeamMatchCard(tm, {
        teamsMap,
        pairsMap,
        subMatches: state.subMatches || [],
        config
    }, isAdmin)).join('')}
            </div>
        </section>
    `;
}

export function renderArchiveBanner(archive) {
    if (!archive) return '';
    return `
        <div class="card card-pad archive-viewing-banner" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;border-color:var(--emerald);">
            <div>
                <div class="section-sub" style="font-weight:700;color:var(--emerald);text-transform:uppercase;font-size:11px;">Đang xem lại lịch sử Tour</div>
                <strong style="font-size:16px;">${escapeHtml(archive.title)}</strong>
                ${archive.champion_name ? `<span class="section-sub" style="margin-left:8px;">🏆 Vô địch: <strong>${escapeHtml(archive.champion_name)}</strong></span>` : ''}
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-action="exit-tour-archive">← Quay lại giải hiện tại</button>
        </div>
    `;
}

export function renderHistoryTab(archives = [], options = {}) {
    const cardsHtml = (archives || []).length > 0
        ? `<div class="live-courts-grid">${archives.map((arc) => `
            <div class="card card-pad">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px;">
                    <div>
                        <div class="section-sub">${new Date(arc.archived_at).toLocaleDateString('vi-VN')}</div>
                        <h3 style="margin:2px 0 0;font-size:16px;">${escapeHtml(arc.title)}</h3>
                    </div>
                    ${arc.champion_name ? `<span class="tag tag-status-completed">🏆 ${escapeHtml(arc.champion_name)}</span>` : ''}
                </div>
                <div class="section-sub" style="margin-bottom:12px;">
                    ${Number(arc.teams_count) || 0} đội · ${Number(arc.matches_count) || 0} lượt đấu
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-primary btn-sm" data-action="view-tour-archive" data-archive-id="${escapeHtml(arc.id)}">Xem kết quả &amp; Video</button>
                    ${options.isAdmin ? `<button type="button" class="btn btn-danger btn-sm" data-action="delete-tour-archive" data-archive-id="${escapeHtml(arc.id)}">Xóa</button>` : ''}
                </div>
            </div>
        `).join('')}</div>`
        : `
            <div class="card card-pad">
                <div class="empty-state">Chưa có lịch sử Tour nào được lưu. Admin có thể vào <strong>Quản trị → Thiết Lập Chung → Lưu Tour vào Lịch sử</strong> sau khi kết thúc mỗi giải.</div>
            </div>
        `;

    return `
        <section class="section-block">
            <div class="section-header">
                <h2 class="section-title">Lịch Sử Các Mùa Giải (Tour)</h2>
                <span class="section-sub">Xem lại bảng xếp hạng, tỉ số từng set và video các giải đấu đã qua</span>
            </div>
            ${cardsHtml}
        </section>
    `;
}

export function renderStandingsTab(state, isAdmin, maskSeed = null, options = {}) {
    const config = normalizeConfig(state.tournament?.config);
    const standings = calculateStandings(state.teams, state.teamMatches, state.subMatches, config);
    const showCutline = standings.length >= 4;
    const includePlayoff = options.includePlayoff !== false;

    const rowsHtml = standings.map((row) => {
        const rankClass = row.rank <= 3 ? `rank-${row.rank}` : '';
        const diffCls = row.pointDiff > 0 ? 'diff-pos' : (row.pointDiff < 0 ? 'diff-neg' : 'diff-zero');
        const setDiffCls = row.setDiff > 0 ? 'diff-pos' : (row.setDiff < 0 ? 'diff-neg' : 'diff-zero');
        const cutlineCls = showCutline && row.rank === 2 ? 'cutline-row' : '';

        const formHtml = (row.form || []).length > 0
            ? `<div class="form-strip">${row.form.slice(-5).map((f) => `<span class="form-badge ${f.toLowerCase()}">${f}</span>`).join('')}</div>`
            : `<span class="section-sub">—</span>`;

        const tieNoteHtml = row.tieNote
            ? `<span class="tie-reason-badge">${escapeHtml(row.tieNote)}</span>`
            : '';
        const avgTimeText = row.avgMatchDurationSeconds !== null
            ? formatMatchDuration(row.avgMatchDurationSeconds)
            : '—';

        return `
            <tr class="${cutlineCls}">
                <td><span class="rank-pill ${rankClass}">${row.rank}</span></td>
                <td class="col-left">
                    <button type="button" class="team-btn" data-action="view-team" data-team-id="${escapeHtml(row.team.id)}">
                        <span class="team-code-dot" style="background:${escapeHtml(row.team.color)}">${escapeHtml(row.team.code)}</span>
                        <span>
                            <span>${escapeHtml(row.team.name)}</span>
                            ${tieNoteHtml ? `<div>${tieNoteHtml}</div>` : ''}
                        </span>
                    </button>
                </td>
                <td class="tabular">
                    <span class="stat-highlight">${row.leaguePoints}đ</span>
                    <span class="sub-caption">${row.teamMatchWins}W-${row.teamMatchLosses}L</span>
                </td>
                <td class="tabular">
                    <strong>${row.subMatchWins}</strong> - ${row.subMatchLosses}
                    <span class="sub-caption">${row.subMatchPoints}đ cặp</span>
                </td>
                <td class="tabular">
                    <span>${row.setsWon} - ${row.setsLost}</span>
                    <span class="sub-caption ${setDiffCls}">${formatSigned(row.setDiff)}</span>
                </td>
                <td class="tabular">
                    <span class="${diffCls}">${formatSigned(row.pointDiff)}</span>
                    <span class="sub-caption">${row.pointsFor}:${row.pointsAgainst}</span>
                </td>
                <td class="tabular">
                    <strong>${escapeHtml(avgTimeText)}</strong>
                    ${row.timedMatchesCount > 0 ? `<span class="sub-caption">${row.timedMatchesCount} trận</span>` : ''}
                </td>
                <td>${formHtml}</td>
            </tr>
        `;
    }).join('');

    const playoffSection = includePlayoff ? renderPlayoffSection(state, isAdmin) : '';
    const teamsCount = (state.teams || []).length;
    const pairsCount = (state.teamPairs || []).length;
    const allTeamMatches = state.teamMatches || [];
    const completedCount = allTeamMatches.filter((tm) => evaluateTeamMatch(tm, state.subMatches, config).effectiveStatus === 'completed').length;
    const liveMatchesCount = allTeamMatches.filter((tm) => evaluateTeamMatch(tm, state.subMatches, config).effectiveStatus === 'live').length;

    return `
        <section class="section-block">
            <div class="section-header">
                <h2 class="section-title">Bảng Xếp Hạng Tổng Đội</h2>
            </div>

            <div class="card">
                <div class="table-wrap">
                    <table class="standings-table">
                        <thead>
                            <tr>
                                <th style="width:58px;">#</th>
                                <th class="col-left">Đội</th>
                                <th>Điểm (TM)</th>
                                <th>Trận cặp</th>
                                <th>Set</th>
                                <th>HS Điểm</th>
                                <th>TG TB/Trận</th>
                                <th>Phong độ</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rowsHtml || '<tr><td colspan="8" style="padding:28px;color:var(--muted);">Chưa có đội tham gia.</td></tr>'}
                        </tbody>
                    </table>
                </div>
                <div class="pulse-mini-grid">
                    <div class="pulse-mini-cell">
                        <strong class="tabular">${teamsCount}</strong>
                        <span>Đội</span>
                    </div>
                    <div class="pulse-mini-cell">
                        <strong class="tabular">${pairsCount}</strong>
                        <span>Cặp đấu</span>
                    </div>
                    <div class="pulse-mini-cell">
                        <strong class="tabular">${completedCount}/${allTeamMatches.length}</strong>
                        <span>Hoàn thành</span>
                    </div>
                    <div class="pulse-mini-cell">
                        <strong class="tabular" style="color:${liveMatchesCount > 0 ? 'var(--crimson)' : 'var(--ink)'};">${liveMatchesCount}</strong>
                        <span>Đang Live</span>
                    </div>
                </div>
                <div class="tiebreaker-bar">
                    <strong>Thứ tự phân hạng:</strong>
                    <span class="tie-step"><span>01</span>Điểm trận cặp (Thắng 1 trận cặp = ${config.pointsPerWin} điểm)</span>
                    <span class="tie-step"><span>02</span>Hiệu số điểm (Điểm ghi &minus; Điểm mất)</span>
                </div>
            </div>

            ${playoffSection}
        </section>
    `;
}

function renderTeamMetaHtml(team, labelText, isTable = false) {
    if (team?.id === 'anon') {
        return '<span class="team-code-dot sm" style="background:#64748b">?</span>';
    }
    if (isTable) {
        return `
            <div class="table-team-cell">
                <span class="team-code-dot sm" style="background:${escapeHtml(team.color)}">${escapeHtml(team.code)}</span>
                <span>${escapeHtml(labelText)}</span>
            </div>
        `;
    }
    return `
        <span class="team-code-dot sm" style="background:${escapeHtml(team.color)}">${escapeHtml(team.code)}</span>
        <span>${escapeHtml(labelText)}</span>
    `;
}

function renderAwardsCardsHtml(pairTop, scorerTop, errorTop, includeHeader = false) {
    const pairContent = pairTop && pairTop.played > 0
        ? `
            <div class="award-winner-name">${escapeHtml(pairTop.playersText)}</div>
            <div class="award-meta">
                ${renderTeamMetaHtml(pairTop.team, pairTop.team.name)}
            </div>
            <div class="award-stat-row tabular">
                <strong>${pairTop.wins} thắng - ${pairTop.losses} thua</strong>
                <span>HS ${formatSigned(pairTop.pointDiff)} (${pairTop.pointsFor}:${pairTop.pointsAgainst})</span>
            </div>
        `
        : '<div class="section-sub">Chưa có cặp đấu nào hoàn thành.</div>';

    const scorerContent = scorerTop && scorerTop.totalPoints > 0
        ? `
            <div class="award-winner-name">${escapeHtml(scorerTop.name)}</div>
            <div class="award-meta">
                ${renderTeamMetaHtml(scorerTop.team, scorerTop.team.name)}
            </div>
            <div class="award-stat-row tabular">
                <strong>${scorerTop.totalPoints} điểm</strong>
                <span>${scorerTop.matchesPlayed} trận · TB ${scorerTop.avgPoints}đ/trận</span>
            </div>
        `
        : '<div class="section-sub">Chưa có điểm tấn công nào được ghi nhận.</div>';

    const errorContent = errorTop && errorTop.totalErrors > 0
        ? `
            <div class="award-winner-name">${escapeHtml(errorTop.name)}</div>
            <div class="award-meta">
                ${renderTeamMetaHtml(errorTop.team, errorTop.team.name)}
            </div>
            <div class="award-stat-row tabular">
                <strong>${errorTop.totalErrors} điểm phòng thủ</strong>
                <span>${errorTop.matchesPlayed} trận · TB ${errorTop.avgErrors}/trận</span>
            </div>
        `
        : '<div class="section-sub">Chưa có điểm phòng thủ nào được ghi nhận.</div>';

    const headHtml = includeHeader
        ? `
            <div class="section-header" style="margin-top:34px;">
                <div>
                    <h2 class="section-title">Bảng Vinh Danh &amp; Thống Kê Cá Nhân</h2>
                    <span class="section-sub">Tổng hợp tất cả các trận · Vinh danh thành tích cuối giải</span>
                </div>
                <button type="button" class="link-btn" data-action="switch-tab" data-tab="awards">Xem Bảng Point &amp; Chi tiết &rarr;</button>
            </div>
        `
        : '';

    return `
        ${headHtml}
        <div class="awards-cards-grid">
            <article class="award-card award-pair">
                <div class="award-kicker">Cặp Đôi Ăn Ý</div>
                <div class="award-criteria">Cặp phối hợp hiệu quả nhất · Trận thắng &rarr; Hiệu số điểm</div>
                ${pairContent}
            </article>
            <article class="award-card award-scorer">
                <div class="award-kicker">Chiến Thần Tấn Công</div>
                <div class="award-criteria">Người chơi ghi nhiều điểm nhất (không phân biệt thắng/thua)</div>
                ${scorerContent}
            </article>
            <article class="award-card award-error">
                <div class="award-kicker">Bậc Thầy Phòng Thủ</div>
                <div class="award-criteria">Người chơi phòng thủ thành công nhiều nhất</div>
                ${errorContent}
            </article>
        </div>
    `;
}

export function renderAwardsVisibilityBar(state, isAdmin = false) {
    if (!isAdmin) return '';
    const config = normalizeConfig(state?.tournament?.config);
    const awardsMode = config.awardsVisibility || 'public';
    const topLimit = config.awardsTopLimit ?? 5;
    return `
        <div class="admin-awards-bar">
            <div class="admin-awards-actions">
                <button type="button" class="mode-pill-btn ${awardsMode === 'public' ? 'active' : ''}" data-action="set-awards-visibility" data-visibility="public">👁 Công khai</button>
                <button type="button" class="mode-pill-btn ${awardsMode === 'anonymous' ? 'active' : ''}" data-action="set-awards-visibility" data-visibility="anonymous">🕶 Ẩn danh</button>
            </div>
            <div class="admin-awards-actions">
                <button type="button" class="mode-pill-btn ${topLimit === 3 ? 'active' : ''}" data-action="set-awards-top-limit" data-limit="3">Top 3</button>
                <button type="button" class="mode-pill-btn ${topLimit === 5 ? 'active' : ''}" data-action="set-awards-top-limit" data-limit="5">Top 5</button>
                <button type="button" class="mode-pill-btn ${topLimit === 10 ? 'active' : ''}" data-action="set-awards-top-limit" data-limit="10">Top 10</button>
                <button type="button" class="mode-pill-btn ${topLimit === 0 ? 'active' : ''}" data-action="set-awards-top-limit" data-limit="0">Tất cả</button>
            </div>
        </div>
    `;
}

export function renderAwardsTab(state, filters = {}, isAdmin = false, maskSeed = null, options = {}) {
    const config = normalizeConfig(state.tournament?.config);
    const awardsMode = config.awardsVisibility || 'public';
    const includeVisibilityBar = options.includeVisibilityBar !== false;

    if (!isAdmin && awardsMode === 'hidden') {
        return `
            <section class="section-block">
                <div class="card anon-locked-card">
                    <div class="anon-locked-icon">🔒</div>
                    <h2 class="section-title" style="margin:0 0 8px;">Thống Kê Cặp Đôi &amp; Cá Nhân đang tạm ẩn</h2>
                    <p class="section-sub" style="margin:0;">Ban tổ chức đang tạm thời ẩn danh sách cặp đôi và điểm cá nhân. Bạn vẫn có thể theo dõi Bảng Xếp Hạng Đội, Lịch Thi Đấu và Đội Hình bình thường.</p>
                </div>
            </section>
        `;
    }

    const teams = [...(state.teams || [])].sort((a, b) => (a.seed_order ?? 0) - (b.seed_order ?? 0));
    const rawPairRows = calculatePairLeaderboard(state.teams, state.teamPairs, state.teamMatches, state.subMatches, config);
    const rawPlayerBoard = calculatePlayerLeaderboard(state.teams, state.teamPairs, state.teamMatches, state.subMatches, config);

    const isAnonView = !isAdmin && awardsMode === 'anonymous';
    const resolvedSeed = Number.isFinite(Number(maskSeed)) && Number(maskSeed) >= 1
        ? Math.floor(Number(maskSeed))
        : config.awardsMaskSeed;
    const maskedData = isAnonView
        ? anonymizeAwardsLeaderboards(rawPairRows, rawPlayerBoard, resolvedSeed)
        : null;
    const pairRowsAll = maskedData ? maskedData.pairRows : rawPairRows;
    const playerBoard = maskedData ? maskedData.playerBoard : rawPlayerBoard;

    const teamFilter = isAnonView ? 'all' : (filters.teamId || 'all');
    const queryNorm = normalizeQuery(filters.query || '');

    const filterPair = (r) => {
        if (teamFilter !== 'all' && r.team.id !== teamFilter) return false;
        if (queryNorm) {
            const hay = normalizeQuery(`${r.playersText} ${r.pair.pair_label} ${r.team.name} ${r.levelName}`);
            if (!hay.includes(queryNorm)) return false;
        }
        return true;
    };
    const filterPlayer = (p) => {
        if (teamFilter !== 'all' && p.team.id !== teamFilter) return false;
        if (queryNorm) {
            const hay = normalizeQuery(`${p.name} ${p.pairLabel} ${p.team.name}`);
            if (!hay.includes(queryNorm)) return false;
        }
        return true;
    };

    const topLimit = config.awardsTopLimit ?? 5;
    const applyTopLimit = (arr) => (topLimit > 0 ? arr.slice(0, topLimit) : arr);
    const filteredPairs = applyTopLimit(isAnonView ? pairRowsAll : pairRowsAll.filter(filterPair));
    const filteredPoints = applyTopLimit(isAnonView ? playerBoard.byPoints : playerBoard.byPoints.filter(filterPlayer));
    const filteredErrors = applyTopLimit(isAnonView ? playerBoard.byErrors : playerBoard.byErrors.filter(filterPlayer));
    const teamColClassAttr = isAnonView ? '' : ' class="col-left"';

    const pairTableRows = filteredPairs.map((r) => {
        const diffCls = r.pointDiff > 0 ? 'diff-pos' : (r.pointDiff < 0 ? 'diff-neg' : 'diff-zero');
        return `
            <tr>
                <td><span class="rank-pill ${r.rank <= 3 ? `rank-${r.rank}` : ''}">${r.rank}</span></td>
                <td class="col-left">
                    <div class="table-pair-cell"><strong>${escapeHtml(r.playersText)}</strong></div>
                </td>
                <td${teamColClassAttr}>
                    ${renderTeamMetaHtml(r.team, r.team.name, true)}
                </td>
                <td class="tabular"><strong>${r.wins}W</strong> - ${r.losses}L</td>
                <td class="tabular">${r.setsWon} - ${r.setsLost}</td>
                <td class="tabular">${r.pointsFor} : ${r.pointsAgainst}</td>
                <td class="tabular"><span class="${diffCls}">${formatSigned(r.pointDiff)}</span></td>
            </tr>
        `;
    }).join('');

    const buildMatchChipsHtml = (logs, metricKey) => {
        if (!logs || logs.length === 0) return '<span class="section-sub">Chưa thi đấu</span>';
        return logs.map((log) => {
            const val = log[metricKey];
            const cls = metricKey === 'points' ? 'pts' : 'defs';
            const prefix = metricKey === 'points' ? `+${val} công` : `+${val} thủ`;
            const titleText = log.scoreSummary ? `${log.roundName} (${log.scoreSummary})` : log.roundName;
            const labelText = log.opponentLabel ? `${log.roundName} vs ${log.opponentLabel}:` : `${log.roundName}:`;
            return `
                <span class="match-log-pill ${cls}" title="${escapeHtml(titleText)}">
                    <span>${escapeHtml(labelText)}</span>
                    <strong>${prefix}</strong>
                </span>
            `;
        }).join('');
    };

    const pointsRows = filteredPoints.map((p) => {
        const detailCol = isAnonView
            ? ''
            : `<td class="col-left match-log-cell"><div class="match-log-list">${buildMatchChipsHtml(p.matchLogs, 'points')}</div></td>`;
        return `
            <tr>
                <td><span class="rank-pill ${p.rank <= 3 ? `rank-${p.rank}` : ''}">${p.rank}</span></td>
                <td class="col-left"><div class="table-pair-cell"><strong>${escapeHtml(p.name)}</strong></div></td>
                <td${teamColClassAttr}>
                    ${renderTeamMetaHtml(p.team, p.team.name, true)}
                </td>
                <td class="tabular">${p.matchesPlayed}</td>
                <td class="tabular"><span class="stat-highlight">${p.totalPoints}</span></td>
                <td class="tabular">${p.avgPoints}</td>
                ${detailCol}
            </tr>
        `;
    }).join('');

    const errorsRows = filteredErrors.map((p) => {
        const detailCol = isAnonView
            ? ''
            : `<td class="col-left match-log-cell"><div class="match-log-list">${buildMatchChipsHtml(p.matchLogs, 'errors')}</div></td>`;
        return `
            <tr>
                <td><span class="rank-pill ${p.rank === 1 ? 'rank-err' : ''}">${p.rank}</span></td>
                <td class="col-left"><div class="table-pair-cell"><strong>${escapeHtml(p.name)}</strong></div></td>
                <td${teamColClassAttr}>
                    ${renderTeamMetaHtml(p.team, p.team.name, true)}
                </td>
                <td class="tabular">${p.matchesPlayed}</td>
                <td class="tabular"><strong style="color:#1D4ED8;font-size:16px;">${p.totalErrors}</strong></td>
                <td class="tabular">${p.avgErrors}</td>
                ${detailCol}
            </tr>
        `;
    }).join('');

    const teamSelectOptions = teams
        .map((t) => `<option value="${escapeHtml(t.id)}" ${teamFilter === t.id ? 'selected' : ''}>${escapeHtml(t.name)}</option>`)
        .join('');
    const searchIcon = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';

    const adminControlsBar = (isAdmin && includeVisibilityBar)
        ? renderAwardsVisibilityBar(state, isAdmin)
        : '';

    const filterOrNoticeBar = isAnonView
        ? ''
        : `
            <div class="filter-bar" style="margin-top:22px;">
                <div class="search-input-wrap">
                    ${searchIcon}
                    <input id="awards-search-input" type="search" class="search-input" data-action="awards-filter-query" value="${escapeHtml(filters.query || '')}" placeholder="Tìm tên người chơi, cặp đấu, đội...">
                </div>
                <select class="select-clean" data-action="awards-filter-team" aria-label="Lọc theo đội">
                    <option value="all">Mọi đội</option>
                    ${teamSelectOptions}
                </select>
            </div>
        `;

    const detailHeadPoints = isAnonView ? '' : '<th class="col-left">Chi Tiết Điểm Sau Mỗi Trận</th>';
    const detailHeadErrors = isAnonView ? '' : '<th class="col-left">Chi Tiết Từng Trận</th>';
    const playerTableColspan = isAnonView ? '6' : '7';

    return `
        <section class="section-block">
            <div class="section-header">
                <div>
                    <h2 class="section-title">Bảng Xếp Hạng Cặp Đôi &amp; Cá Nhân</h2>
                    <span class="section-sub">Tổng hợp toàn giải (vòng tròn &amp; playoff) · Vinh danh Cặp Đôi Ăn Ý, Chiến Thần Tấn Công &amp; Bậc Thầy Phòng Thủ</span>
                </div>
            </div>

            ${adminControlsBar}

            ${renderAwardsCardsHtml(pairRowsAll[0], playerBoard.byPoints[0], playerBoard.byErrors[0], false)}

            ${filterOrNoticeBar}

            <div class="section-header" style="margin-top:18px;">
                <h3 class="section-title" style="font-size:19px;">1. Cặp Đôi Ăn Ý</h3>
                <span class="section-sub">Xếp hạng cặp đôi xuất sắc nhất giải: Trận thắng &rarr; Hiệu số điểm &rarr; Hiệu số Set</span>
            </div>
            <div class="card">
                <div class="table-wrap">
                    <table class="standings-table">
                        <thead>
                            <tr>
                                <th style="width:54px;">#</th>
                                <th class="col-left">Cặp Đôi</th>
                                <th${teamColClassAttr}>Đội</th>
                                <th>Thắng - Thua</th>
                                <th>Set</th>
                                <th>Điểm (Ghi:Thua)</th>
                                <th>HS Điểm</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${pairTableRows || '<tr><td colspan="7" style="padding:24px;color:var(--muted);">Chưa có dữ liệu cặp đấu.</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>

            <div class="section-header" style="margin-top:28px;">
                <h3 class="section-title" style="font-size:19px;">2. Chiến Thần Tấn Công</h3>
                <span class="section-sub">Vinh danh người chơi ghi nhiều điểm nhất toàn giải, bất kể đội thắng hay thua</span>
            </div>
            <div class="card">
                <div class="table-wrap">
                    <table class="standings-table">
                        <thead>
                            <tr>
                                <th style="width:54px;">#</th>
                                <th class="col-left">Người chơi</th>
                                <th${teamColClassAttr}>Đội</th>
                                <th>Trận</th>
                                <th>Tổng Điểm</th>
                                <th>TB/Trận</th>
                                ${detailHeadPoints}
                            </tr>
                        </thead>
                        <tbody>
                            ${pointsRows || `<tr><td colspan="${playerTableColspan}" style="padding:24px;color:var(--muted);">Chưa có điểm tấn công nào được ghi nhận.</td></tr>`}
                        </tbody>
                    </table>
                </div>
            </div>

            <div class="section-header" style="margin-top:28px;">
                <h3 class="section-title" style="font-size:19px;">3. Bậc Thầy Phòng Thủ</h3>
                <span class="section-sub">Ghi nhận tổng số pha phòng thủ thành công qua từng trận</span>
            </div>
            <div class="card">
                <div class="table-wrap">
                    <table class="standings-table">
                        <thead>
                            <tr>
                                <th style="width:54px;">#</th>
                                <th class="col-left">Người chơi</th>
                                <th${teamColClassAttr}>Đội</th>
                                <th>Trận</th>
                                <th>Phòng Thủ</th>
                                <th>TB/Trận</th>
                                ${detailHeadErrors}
                            </tr>
                        </thead>
                        <tbody>
                            ${errorsRows || `<tr><td colspan="${playerTableColspan}" style="padding:24px;color:var(--muted);">Chưa có điểm phòng thủ nào được ghi nhận.</td></tr>`}
                        </tbody>
                    </table>
                </div>
            </div>
        </section>
    `;
}

function renderRoundSummaryTable(allMatches, context, activeRound = 'all') {
    if (!allMatches || allMatches.length === 0) return '';
    const { teamsMap, subMatches, config } = context;

    const roundsMap = new Map();
    for (const tm of allMatches) {
        const key = tm.round_name || `Vòng ${tm.round_number || 1}`;
        if (!roundsMap.has(key)) roundsMap.set(key, []);
        roundsMap.get(key).push(tm);
    }

    const rowsHtml = Array.from(roundsMap.entries()).map(([roundName, list]) => {
        const matchupsHtml = list.map((tm) => {
            const tA = teamsMap.get(tm.team_a_id);
            const tB = teamsMap.get(tm.team_b_id);
            const ev = evaluateTeamMatch(tm, subMatches, config);
            const scoreStr = (ev.effectiveStatus === 'completed' || ev.effectiveStatus === 'live')
                ? ` <strong class="tabular">(${ev.subWinsA}-${ev.subWinsB})</strong>`
                : '';
            const liveMark = ev.effectiveStatus === 'live' ? ' <span class="pulse-dot" style="display:inline-block;width:6px;height:6px;vertical-align:middle;"></span>' : '';
            return `<span class="round-pair-chip">${escapeHtml(tA?.code || '?')} vs ${escapeHtml(tB?.code || '?')}${scoreStr}${liveMark}</span>`;
        }).join('');

        const isSelected = activeRound === roundName;
        return `
            <tr class="${isSelected ? 'round-row-active' : ''}">
                <td style="width:128px;">
                    <button type="button" class="round-link-btn" data-action="filter-round-btn" data-round="${escapeHtml(isSelected ? 'all' : roundName)}">
                        ${escapeHtml(roundName)}
                    </button>
                </td>
                <td class="col-left">
                    <div class="round-chip-wrap">${matchupsHtml}</div>
                </td>
            </tr>
        `;
    }).join('');

    return `
        <div class="card">
            <div class="table-wrap">
                <table class="standings-table round-summary-table">
                    <thead>
                        <tr>
                            <th>Vòng</th>
                            <th class="col-left">Các Cuộc Đối Đầu (Team Match)</th>
                        </tr>
                    </thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>
        </div>
    `;
}

export function renderMatchesTab(state, filters, isAdmin) {
    const config = normalizeConfig(state.tournament?.config);
    const teamsMap = new Map((state.teams || []).map((t) => [t.id, t]));
    const pairsMap = new Map((state.teamPairs || []).map((p) => [p.id, p]));
    const context = { teamsMap, pairsMap, subMatches: state.subMatches || [], config };
    const queryNorm = normalizeQuery(filters.query || '');

    const allMatches = [...(state.teamMatches || [])].sort((a, b) => {
        if ((a.stage || 'round_robin') !== (b.stage || 'round_robin')) {
            return a.stage === 'playoff' ? 1 : -1;
        }
        if ((a.round_number ?? 1) !== (b.round_number ?? 1)) {
            return (a.round_number ?? 1) - (b.round_number ?? 1);
        }
        return (a.sort_order ?? 1) - (b.sort_order ?? 1);
    });

    const roundOptions = Array.from(new Set(allMatches.map((m) => m.round_name))).filter(Boolean);

    const filtered = allMatches.filter((tm) => {
        const ev = evaluateTeamMatch(tm, state.subMatches, config);
        if (filters.status !== 'all' && ev.effectiveStatus !== filters.status) return false;
        if (filters.round !== 'all' && tm.round_name !== filters.round) return false;
        if (filters.teamId !== 'all' && tm.team_a_id !== filters.teamId && tm.team_b_id !== filters.teamId) return false;

        if (queryNorm) {
            const sides = resolveTeamMatchDisplaySides(tm, teamsMap, state.subMatches);
            const tA = sides.teamA;
            const tB = sides.teamB;
            const haystackParts = [
                tA?.name, tA?.code, tB?.name, tB?.code, tm.court, formatScheduleRaw(tm.scheduled_time), tm.round_name,
                sides.isTraining ? 'training dau tap' : ''
            ];
            for (const sm of ev.subMatches) {
                const pA = resolveSubMatchPairPlayers(sm, sm.pair_a_id ? pairsMap.get(sm.pair_a_id) : null, 'a');
                const pB = resolveSubMatchPairPlayers(sm, sm.pair_b_id ? pairsMap.get(sm.pair_b_id) : null, 'b');
                const smSched = resolveSubMatchSchedule(sm, tm);
                if (smSched.court) haystackParts.push(smSched.court);
                if (smSched.scheduleLabel) haystackParts.push(smSched.scheduleLabel);
                if (pA) haystackParts.push(pA.pair_label, pA.player_1, pA.player_2);
                if (pB) haystackParts.push(pB.pair_label, pB.player_1, pB.player_2);
            }
            const haystack = normalizeQuery(haystackParts.filter(Boolean).join(' '));
            if (!haystack.includes(queryNorm)) return false;
        }

        return true;
    });

    const teamSelectOptions = (state.teams || [])
        .map((t) => `<option value="${escapeHtml(t.id)}" ${filters.teamId === t.id ? 'selected' : ''}>${escapeHtml(t.name)}</option>`)
        .join('');

    const roundPills = [
        `<button type="button" class="filter-pill ${filters.round === 'all' ? 'active' : ''}" data-action="filter-round-btn" data-round="all">Tất cả vòng</button>`,
        ...roundOptions.map((r) => `<button type="button" class="filter-pill ${filters.round === r ? 'active' : ''}" data-action="filter-round-btn" data-round="${escapeHtml(r)}">${escapeHtml(r)}</button>`)
    ].join('');

    const searchIcon = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';

    return `
        <section class="section-block">
            <div class="section-header">
                <h2 class="section-title">Lịch Thi Đấu</h2>
            </div>

            <div class="filter-bar">
                <div class="pill-group" role="group" aria-label="Lọc theo vòng">
                    ${roundPills}
                </div>

                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <div class="search-input-wrap">
                        ${searchIcon}
                        <input id="matches-search-input" type="search" class="search-input" data-action="filter-query" value="${escapeHtml(filters.query || '')}" placeholder="Tìm tên người chơi, cặp, đội...">
                    </div>

                    <div class="pill-group" role="group" aria-label="Lọc theo trạng thái">
                        <button type="button" class="filter-pill ${filters.status === 'all' ? 'active' : ''}" data-action="filter-status" data-value="all">Tất cả</button>
                        <button type="button" class="filter-pill ${filters.status === 'live' ? 'active' : ''}" data-action="filter-status" data-value="live">Trực tiếp</button>
                        <button type="button" class="filter-pill ${filters.status === 'completed' ? 'active' : ''}" data-action="filter-status" data-value="completed">Hoàn thành</button>
                        <button type="button" class="filter-pill ${filters.status === 'upcoming' ? 'active' : ''}" data-action="filter-status" data-value="upcoming">Sắp đấu</button>
                    </div>

                    <select class="select-clean" data-action="filter-team" aria-label="Lọc theo đội">
                        <option value="all">Mọi đội</option>
                        ${teamSelectOptions}
                    </select>
                </div>
            </div>

            ${filtered.length > 0
            ? `<div class="matches-stack">${filtered.map((tm) => renderTeamMatchCard(tm, context, isAdmin, {
                liveOnly: filters.status === 'live',
                compactSummary: filters.status !== 'live',
                searchQuery: filters.query || ''
            })).join('')}</div>`
            : `<div class="card card-pad" style="text-align:center;color:var(--muted);">Không có trận đấu nào khớp tìm kiếm hoặc bộ lọc hiện tại.</div>`
        }
        </section>
    `;
}

export function renderTeamsTab(state, query = '') {
    const config = normalizeConfig(state.tournament?.config);
    const standings = calculateStandings(state.teams, state.teamMatches, state.subMatches, config);
    const rankMap = new Map(standings.map((r) => [r.team.id, r]));
    const pairStats = calculatePairStats(state.teamPairs, state.teamMatches, state.subMatches, config);
    const queryNorm = normalizeQuery(query);

    const sortedTeams = [...(state.teams || [])]
        .sort((a, b) => (a.seed_order ?? 0) - (b.seed_order ?? 0))
        .filter((team) => {
            if (!queryNorm) return true;
            const teamPairs = (state.teamPairs || []).filter((p) => p.team_id === team.id);
            const hay = normalizeQuery([
                team.name, team.code,
                ...teamPairs.flatMap((p) => [p.pair_label, p.player_1, p.player_2])
            ].join(' '));
            return hay.includes(queryNorm);
        });

    const cardsHtml = sortedTeams.map((team) => {
        const standing = rankMap.get(team.id);
        const teamPairs = (state.teamPairs || [])
            .filter((p) => p.team_id === team.id)
            .sort((a, b) => a.level_index - b.level_index);

        const pairsHtml = teamPairs.map((pair) => {
            const pStat = pairStats.get(pair.id) || { wins: 0, losses: 0, pointDiff: 0 };
            const levelLabel = config.levelNames[pair.level_index - 1] || `Level ${pair.level_index}`;
            const p1 = String(pair.player_1 || '').trim();
            const p2 = String(pair.player_2 || '').trim();
            const players = p1
                ? `${p1}${p2 ? ` - ${p2}` : ' - ? (Partner linh hoạt)'}`
                : 'Chưa cập nhật người chơi';

            return `
                <div class="lineup-item">
                    <div>
                        <div class="lineup-level">${escapeHtml(levelLabel)} · ${escapeHtml(pair.pair_label)}</div>
                        <div class="lineup-names">${escapeHtml(players)}</div>
                    </div>
                    <div class="lineup-stat tabular">
                        <span>${pStat.wins}W-${pStat.losses}L</span>
                        <span class="sub-caption">HS ${formatSigned(pStat.pointDiff)}</span>
                    </div>
                </div>
            `;
        }).join('');

        return `
            <article class="team-card">
                <div class="team-card-head">
                    <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                        <span class="team-code-dot" style="background:${escapeHtml(team.color)}">${escapeHtml(team.code)}</span>
                        <h3 class="team-card-title">${escapeHtml(team.name)}</h3>
                    </div>
                    <span class="team-card-rank">#${standing?.rank ?? '-'} · ${standing?.teamMatchWins ?? 0}W-${standing?.teamMatchLosses ?? 0}L</span>
                </div>
                <div class="lineup-list">
                    ${pairsHtml}
                </div>
            </article>
        `;
    }).join('');

    const searchIcon = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';

    return `
        <section class="section-block">
            <div class="section-header">
                <div>
                    <h2 class="section-title">Đội Hình Cố Định</h2>
                    <div class="section-sub">${(state.teams || []).length} đội · ${config.levelsCount} cặp cố định/đội</div>
                </div>
                <div class="search-input-wrap">
                    ${searchIcon}
                    <input id="teams-search-input" type="search" class="search-input" data-action="filter-query" value="${escapeHtml(query)}" placeholder="Tìm người chơi hoặc tên đội...">
                </div>
            </div>
            <div class="teams-grid">
                ${cardsHtml || '<div class="card card-pad">Không tìm thấy đội hoặc người chơi phù hợp.</div>'}
            </div>
        </section>
    `;
}

export function renderRulesTab(state) {
    const config = normalizeConfig(state.tournament?.config);
    const teams = [...(state.teams || [])].sort((a, b) => (a.seed_order ?? 0) - (b.seed_order ?? 0));
    const teamsMap = new Map(teams.map((t) => [t.id, t]));
    const teamCount = teams.length;
    const totalPairs = (state.teamPairs || []).length;
    const rrRounds = teamCount >= 2 ? (teamCount % 2 === 0 ? teamCount - 1 : teamCount) * (config.doubleRoundRobin ? 2 : 1) : 0;
    const majorityNeed = Math.floor(config.levelsCount / 2) + 1;

    const rrMatches = (state.teamMatches || [])
        .filter((m) => (m.stage || 'round_robin') === 'round_robin')
        .sort((a, b) => (a.round_number ?? 1) - (b.round_number ?? 1) || (a.sort_order ?? 1) - (b.sort_order ?? 1));
    const totalSubMatches = rrMatches.length * config.levelsCount;

    const bestOfLabel = config.bestOf === 1
        ? '1 Set duy nhất (Best of 1)'
        : (config.bestOf === 5 ? '5 Set thắng 3 (Best of 5)' : `3 Set thắng 2 (Best of ${config.bestOf})`);
    const scoringShort = `${config.pointsPerSet} chạm${config.winByTwo ? ' – Cách biệt 2' : ''}${config.pointCap > 0 ? ` – Max ${config.pointCap}` : ''}`;
    const switchCourtText = config.switchCourtAtPoint > 0
        ? `Đổi sân khi một bên đạt <strong>${config.switchCourtAtPoint} điểm</strong>.`
        : '<strong>Không đổi sân giữa trận</strong> trừ khi có 1 bên yêu cầu.';

    const rrRoundsHtml = renderRoundSummaryTable(rrMatches, {
        teamsMap,
        subMatches: state.subMatches || [],
        config
    });

    return `
        <section class="section-block">
            <div class="section-header">
                <h2 class="section-title">Thể Thức Team League — Fixed Lineup</h2>
                <span class="section-sub">Rõ ràng, công bằng và đề cao tinh thần đồng đội</span>
            </div>

            <div class="rules-summary-banner">
                <div>
                    <div class="section-sub" style="text-transform:uppercase;letter-spacing:0.8px;font-weight:700;color:var(--primary);">Quy mô giải đấu</div>
                    <strong>${totalPairs} cặp &rarr; ${teamCount} đội &rarr; ${config.levelsCount} cặp/đội</strong>
                    <div class="rules-official-time">Thời gian thi đấu chính thức: <strong>28/12/2026 · 2:00 PM</strong></div>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                    <span class="tag tag-round">Vòng tròn ${config.doubleRoundRobin ? '2 lượt' : '1 lượt'} (${rrRounds} vòng)</span>
                    <span class="tag tag-playoff">Best of ${config.bestOf} · ${scoringShort}</span>
                </div>
            </div>

            <div class="rules-cards-grid">
                <article class="rule-step-card">
                    <div class="rule-step-head">
                        <span class="rule-step-badge">01</span>
                        <h3>Cơ cấu đội &amp; Quy tắc kết cặp</h3>
                    </div>
                    <ul>
                        <li>Toàn giải có <strong>22 người đăng ký</strong> chia thành <strong>${teamCount} đội</strong> (${escapeHtml(teams.map((t) => t.code).join(', '))}), <strong>4 Captain (Group 1)</strong>.</li>
                        <li><strong>Team A &amp; Team D (5 người):</strong> Captain Group 1 chọn partner linh hoạt trước mỗi Team Match (<code>A1 - ?</code>, <code>D1 - ?</code>); Group 2 &amp; Group 3 cố định.</li>
                        <li><strong>Team B &amp; Team C (6 người):</strong> Captain chọn partner trước giải và giữ cố định xuyên suốt giải cùng Group 2 &amp; Group 3.</li>
                        <li>Chốt đội hình mỗi trận trước khi bắt đầu lượt thi đấu.</li>
                    </ul>
                </article>

                <article class="rule-step-card">
                    <div class="rule-step-head">
                        <span class="rule-step-badge">02</span>
                        <h3>Thể thức trận &amp; Điểm số</h3>
                    </div>
                    <ul>
                        <li>Mỗi trận cặp thi đấu <strong>${bestOfLabel}</strong>, mỗi Set <strong>${scoringShort}</strong>.</li>
                        <li><strong>Chỉ bên phát bóng mới được ghi điểm.</strong> ${config.pointCap > 0 ? `Chạm <strong>${config.pointCap} điểm</strong> là thắng ngay, kể cả tỷ số <span style="white-space:nowrap;">${config.pointCap}&ndash;${config.pointCap - 1}</span>.` : ''}</li>
                        <li>${switchCourtText}</li>
                        <li>Thi đấu đầy đủ <strong>${config.levelsCount} trận cặp mỗi cuộc đối đầu</strong>${totalSubMatches > 0 ? ` (tổng ${totalSubMatches} trận vòng tròn)` : ''} ngay cả khi đã xác định đội thắng.</li>
                    </ul>
                </article>

                <article class="rule-step-card">
                    <div class="rule-step-head">
                        <span class="rule-step-badge">03</span>
                        <h3>Tính điểm &amp; Thứ tự xếp hạng đội</h3>
                    </div>
                    <ol>
                        <li><strong>Điểm trận cặp</strong> (Thắng 1 trận cặp = ${config.pointsPerWin} điểm)</li>
                        <li><strong>Hiệu số điểm</strong> (tổng điểm ghi được &minus; tổng điểm bị mất)</li>
                    </ol>
                </article>
            </div>

            <div class="rules-detail-block">
                <div class="section-header">
                    <h3 class="section-title">Quy Định Thi Đấu Chính Thức</h3>
                    <span class="section-sub">Áp dụng cho toàn bộ các trận trong giải</span>
                </div>

                <div class="rules-cards-grid">
                    <article class="rule-step-card">
                        <div class="rule-step-head">
                            <span class="rule-step-badge">1</span>
                            <div class="rule-step-title-wrap">
                                <h3>Điểm số</h3>
                                <div class="rule-step-sub">${scoringShort}</div>
                            </div>
                        </div>
                        <ul>
                            <li>Đạt từ <strong>${config.pointsPerSet} điểm</strong>${config.winByTwo ? ' và cách biệt ít nhất <strong>2 điểm</strong>' : ''} thì thắng.</li>
                            ${config.winByTwo ? '<li>Nếu chưa cách biệt 2 điểm, tiếp tục thi đấu.</li>' : ''}
                            ${config.pointCap > 0 ? `<li>Chạm <strong>${config.pointCap} điểm</strong> là thắng ngay, kể cả tỷ số <strong style="white-space:nowrap;">${config.pointCap}&ndash;${config.pointCap - 1}</strong>.</li>` : ''}
                            <li>Chỉ bên phát bóng mới được ghi điểm.</li>
                        </ul>
                    </article>

                    <article class="rule-step-card">
                        <div class="rule-step-head">
                            <span class="rule-step-badge">2</span>
                            <h3>Phát bóng &amp; chọn sân</h3>
                        </div>
                        <ul>
                            <li>Mỗi cặp cử một người đại diện <strong>oẳn tù xì</strong>.</li>
                            <li>Bên thắng phát bóng trước, bên thua chọn sân.</li>
                            <li>${switchCourtText}</li>
                        </ul>
                    </article>

                    <article class="rule-step-card">
                        <div class="rule-step-head">
                            <span class="rule-step-badge">3</span>
                            <h3>Quy ước bóng IN/OUT &amp; chạm vạch</h3>
                        </div>
                        <ul>
                            <li>Bóng chạm bất kỳ phần nào của vạch giới hạn sân được tính là <strong>IN</strong>; rơi hoàn toàn ngoài vạch được tính là <strong>OUT</strong>.</li>
                            <li>Riêng khi phát bóng: bóng chạm vạch bếp (<strong>Kitchen</strong>) được tính là <strong>lỗi</strong>; chạm các vạch còn lại của ô đích là hợp lệ.</li>
                            <li>Hai cặp tự thống nhất tình huống IN/OUT (với sự hỗ trợ của khán giả). Nếu không thống nhất được thì <strong>đánh lại pha bóng</strong>, giữ nguyên điểm số và lượt phát bóng.</li>
                        </ul>
                    </article>

                    <article class="rule-step-card">
                        <div class="rule-step-head">
                            <span class="rule-step-badge">4</span>
                            <h3>Quy định khu vực bếp (Kitchen)</h3>
                        </div>
                        <ul>
                            <li>Vạch bếp được tính là <strong>một phần của khu vực bếp</strong>.</li>
                            <li>Không được đánh bóng trực tiếp trên không (<strong>volley</strong>) khi chân hoặc bất kỳ bộ phận nào của cơ thể đang chạm bếp hoặc vạch bếp.</li>
                            <li>Sau khi volley, nếu quán tính khiến người chơi bước, ngã hoặc chạm (bao gồm chống vợt) vào bếp thì vẫn tính là <strong>lỗi</strong>, kể cả khi pha bóng đã kết thúc.</li>
                            <li>Được phép đứng trong bếp để đánh bóng đã nảy.</li>
                        </ul>
                    </article>

                    <article class="rule-step-card">
                        <div class="rule-step-head">
                            <span class="rule-step-badge">5</span>
                            <div class="rule-step-title-wrap">
                                <h3>Hai lần nảy bóng</h3>
                                <div class="rule-step-sub">Double Bounce Rule</div>
                            </div>
                        </div>
                        <ul>
                            <li>Bên nhận giao bóng phải để bóng nảy <strong>một lần</strong> trước khi đánh trả.</li>
                            <li>Bên giao bóng cũng phải để bóng trả về nảy <strong>một lần</strong> trước khi đánh.</li>
                            <li>Sau đó, hai bên được phép volley hoặc đánh bóng sau khi nảy.</li>
                        </ul>
                    </article>

                    <article class="rule-step-card">
                        <div class="rule-step-head">
                            <span class="rule-step-badge">6</span>
                            <h3>Các quy định khác</h3>
                        </div>
                        <ul>
                            <li>Bóng phát chạm lưới nhưng vẫn rơi vào đúng khu vực giao bóng hợp lệ thì <strong>tiếp tục thi đấu</strong>.</li>
                            <li>Người chơi, trang phục hoặc vợt chạm lưới khi bóng còn trong cuộc được tính là <strong>lỗi</strong>.</li>
                            <li>Các tranh chấp khác không thể tự giải quyết sẽ do <strong>BTC quyết định</strong>.</li>
                        </ul>
                    </article>

                    <article class="rule-step-card rule-step-card-wide">
                        <div class="rule-step-head">
                            <span class="rule-step-badge">&check;</span>
                            <h3>Nguyên tắc điều phối 2 sân thi đấu</h3>
                        </div>
                        <ul class="rules-dispatch-list">
                            <li>Sử dụng đồng thời <strong>2 sân</strong>, không phân sân cố định.</li>
                            <li>Bắt đầu bằng <strong>trận 01 và 02</strong>.</li>
                            <li>Sân nào trống trước thì tổ chức trận tiếp theo.</li>
                            <li>Nếu trận tiếp theo có VĐV đang thi đấu hoặc muốn nghỉ giải lao, tạm bỏ qua để tổ chức trận đủ điều kiện kế tiếp.</li>
                            <li>Ưu tiên các trận đã bị tạm hoãn ngay khi đủ nhân sự.</li>
                            <li>Captain chủ động chuẩn bị partner cho các trận <strong>Group 1</strong>.</li>
                        </ul>
                    </article>
                </div>
            </div>

            ${rrMatches.length > 0 ? `<div style="margin-top:28px;"><div class="section-header"><h3 class="section-title">Lịch Thi Đấu Vòng Tròn (${rrRounds} vòng)</h3><span class="section-sub">Nhấn tên vòng để xem chi tiết từng Set</span></div>${rrRoundsHtml}</div>` : ''}
        </section>
    `;
}

export function normalizeCourtCode(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const m = raw.match(/(\d+)/);
    if (!m) return raw.toLowerCase();
    const num = Number(m[1]);
    return num < 10 ? `0${num}` : String(num);
}

function renderMatchRecordingsSection(recordings = [], isAdmin = false) {
    const visible = (recordings || []).filter((r) => r.status === 'ready' || isAdmin || r.status === 'recording' || r.status === 'processing');
    if (visible.length === 0) return '';

    const itemsHtml = visible.map((rec) => {
        const statusMap = {
            ready: { label: 'Sẵn sàng xem lại', cls: 'tag-status-completed' },
            recording: { label: '● Đang ghi hình', cls: 'tag-status-live' },
            processing: { label: '⏳ Đang xử lý video...', cls: 'tag-round' },
            pending: { label: 'Đang chờ ghi', cls: 'tag-round' },
            failed: { label: 'Lỗi ghi hình', cls: 'tag-status-live' }
        };
        const st = statusMap[rec.status] || { label: rec.status, cls: 'tag-round' };
        const durationTxt = rec.duration_seconds
            ? `${Math.floor(rec.duration_seconds / 60)}:${String(rec.duration_seconds % 60).padStart(2, '0')}`
            : '';

        return `
            <div class="recording-replay-card">
                <div class="recording-replay-head">
                    <span class="tag ${st.cls}">${escapeHtml(st.label)}</span>
                    <div style="display:flex;align-items:center;gap:8px;">
                        ${durationTxt ? `<span class="section-sub tabular">Thời lượng: ${escapeHtml(durationTxt)}</span>` : ''}
                        ${isAdmin ? `<button type="button" class="btn btn-danger btn-sm" data-action="delete-match-recording" data-recording-id="${escapeHtml(rec.id)}">Xóa</button>` : ''}
                    </div>
                </div>
                ${rec.status === 'ready' && rec.playback_url
                    ? `<video class="recording-replay-video" controls playsinline preload="metadata" src="${escapeHtml(rec.playback_url)}"></video>`
                    : (rec.status === 'failed' && isAdmin && rec.error_message
                        ? `<div class="section-sub" style="color:var(--crimson);margin-top:6px;">${escapeHtml(rec.error_message)}</div>`
                        : '')}
            </div>
        `;
    }).join('');

    return `
        <div class="match-recordings-section">
            <div class="history-section-label">Video Trận Đấu (Replay)</div>
            <div class="recording-replay-list">${itemsHtml}</div>
        </div>
    `;
}

export function renderTvCourtScoreboardHtml(tvCourtId, state) {
    const config = normalizeConfig(state.tournament?.config);
    const teamsMap = new Map((state.teams || []).map((t) => [t.id, t]));
    const pairsMap = new Map((state.teamPairs || []).map((p) => [p.id, p]));
    const context = { teamsMap, pairsMap, subMatches: state.subMatches || [], config };
    const normCourt = normalizeCourtCode(tvCourtId);

    const activeStream = (state.matchStreams || []).find(
        (s) => normalizeCourtCode(s.court_id) === normCourt && ['live', 'connecting', 'interrupted', 'created'].includes(s.status)
    );

    let targetTm = activeStream
        ? (state.teamMatches || []).find((m) => m.id === activeStream.team_match_id)
        : null;

    if (!targetTm) {
        targetTm = (state.teamMatches || []).find((tm) => {
            const ev = evaluateTeamMatch(tm, state.subMatches, config);
            if (ev.effectiveStatus !== 'live') return false;
            const matchCourts = getTeamMatchCourts(ev.subMatches, tm).map(normalizeCourtCode);
            return matchCourts.includes(normCourt) || normalizeCourtCode(tm.court) === normCourt;
        }) || null;
    }

    if (!targetTm) {
        return `
            <div class="card card-pad tv-empty-card">
                <div class="tv-empty-title">Court ${escapeHtml(normCourt)} — Chưa có trận đang LIVE</div>
                <p class="section-sub" style="margin:6px 0 0;">Màn hình sẽ tự động hiển thị video và tỷ số ngay khi trọng tài bấm LIVE trên sân này.</p>
            </div>
        `;
    }

    return renderTeamMatchCard(targetTm, context, false, { liveOnly: true });
}

export function renderTvModeView(state, options = {}) {
    const config = normalizeConfig(state.tournament?.config);
    const teamsMap = new Map((state.teams || []).map((t) => [t.id, t]));
    const pairsMap = new Map((state.teamPairs || []).map((p) => [p.id, p]));
    const context = { teamsMap, pairsMap, subMatches: state.subMatches || [], config };
    const refreshIcon = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';

    if (options.tvCourtId) {
        const normCourt = normalizeCourtCode(options.tvCourtId);
        const activeStream = (state.matchStreams || []).find(
            (s) => normalizeCourtCode(s.court_id) === normCourt && ['live', 'connecting', 'interrupted', 'created'].includes(s.status)
        );
        const isLiveStream = activeStream && activeStream.status === 'live';

        return `
            <section class="tv-shell tv-court-shell" data-tv-court="${escapeHtml(normCourt)}" data-stream-id="${escapeHtml(activeStream?.id || '')}">
                <div class="tv-topbar">
                    <div class="tv-topbar-info">
                        <div class="tv-topbar-meta">
                            <span id="tv-live-pill" class="tag ${isLiveStream ? 'tag-status-live' : 'tag-round'}">
                                ${isLiveStream ? '<span class="pulse-dot"></span>LIVE' : 'CHỜ PHÁT'} · COURT ${escapeHtml(normCourt)}
                            </span>
                            <span id="tv-video-conn-status" class="tv-live-count">${isLiveStream ? 'Đang kết nối video...' : 'Chưa có camera phát'}</span>
                        </div>
                        <h1 class="tv-title">${escapeHtml(state.tournament.name)} — Sân ${escapeHtml(normCourt)}</h1>
                    </div>
                    <div class="tv-topbar-actions">
                        <a href="#tv" class="smallbtn tv-btn-back">Quay lại</a>
                        <button type="button" class="smallbtn" data-action="tv-fullscreen">Toàn màn hình</button>
                        <button type="button" class="smallbtn" data-action="tv-unmute-video">Bật tiếng</button>
                        <button type="button" class="smallbtn icon-only" data-action="refresh-data" title="Làm mới" aria-label="Làm mới">${refreshIcon}</button>
                        <button type="button" class="smallbtn tv-btn-exit" data-action="toggle-tv-mode">Thoát TV</button>
                    </div>
                </div>

                <div class="tv-court-layout">
                    <div class="tv-video-stage">
                        <video id="tv-live-video" class="tv-live-video" autoplay playsinline muted></video>
                        <div id="tv-video-placeholder" class="tv-video-placeholder ${isLiveStream ? 'hidden' : ''}">
                            <div class="tv-placeholder-badge">COURT ${escapeHtml(normCourt)}</div>
                            <div class="tv-placeholder-title">${isLiveStream ? 'Đang kết nối luồng camera...' : 'Đang chờ tín hiệu Camera từ sân'}</div>
                            <div class="section-sub">TV tự động kết nối ngay khi máy quay bấm Bắt đầu Live</div>
                        </div>
                    </div>
                    <div id="tv-court-scoreboard" class="tv-court-scoreboard">
                        ${renderTvCourtScoreboardHtml(normCourt, state)}
                    </div>
                </div>
            </section>
        `;
    }

    const activeCourtEntries = new Map();

    // 1. Courts with an active stream
    for (const s of state.matchStreams || []) {
        if (!['created', 'connecting', 'live', 'interrupted'].includes(s.status)) continue;
        const code = normalizeCourtCode(s.court_id) || '01';
        const tm = (state.teamMatches || []).find((m) => m.id === s.team_match_id) || null;
        const sm = s.sub_match_id
            ? (state.subMatches || []).find((x) => x.id === s.sub_match_id) || null
            : null;
        activeCourtEntries.set(code, { code, activeStream: s, targetTm: tm, activeSub: sm });
    }

    // 2. Courts with a sub_match strictly in 'live' status (Đang đấu)
    for (const sm of state.subMatches || []) {
        if (sm.status !== 'live') continue;
        const tm = (state.teamMatches || []).find((m) => m.id === sm.team_match_id) || null;
        if (!tm) continue;
        const code = normalizeCourtCode(sm.format_override?.court || tm.court) || '01';
        const existing = activeCourtEntries.get(code);
        if (!existing) {
            activeCourtEntries.set(code, { code, activeStream: null, targetTm: tm, activeSub: sm });
        } else if (!existing.activeSub) {
            existing.activeSub = sm;
        }
    }

    const activeCourtsList = Array.from(activeCourtEntries.values()).sort((a, b) => a.code.localeCompare(b.code));

    const renderPpaBugForCourt = (courtCode, activeStream, targetTm, activeSub) => {
        const sides = targetTm ? resolveTeamMatchDisplaySides(targetTm, teamsMap, state.subMatches) : { teamA: null, teamB: null };
        const sm = activeSub
            || (activeStream?.sub_match_id ? (state.subMatches || []).find((s) => s.id === activeStream.sub_match_id) : null)
            || (targetTm ? (state.subMatches || []).find((s) => s.team_match_id === targetTm.id && s.status === 'live') || (state.subMatches || []).find((s) => s.team_match_id === targetTm.id) : null);
        const pairA = sm ? resolveSubMatchPairPlayers(sm, sm.pair_a_id ? pairsMap.get(sm.pair_a_id) : null, 'a') : null;
        const pairB = sm ? resolveSubMatchPairPlayers(sm, sm.pair_b_id ? pairsMap.get(sm.pair_b_id) : null, 'b') : null;
        const nameA = [pairA?.player_1, pairA?.player_2].filter(Boolean).join(' / ') || sides.teamA?.name || 'Team A';
        const nameB = [pairB?.player_1, pairB?.player_2].filter(Boolean).join(' / ') || sides.teamB?.name || 'Team B';
        const sets = Array.isArray(sm?.sets) && sm.sets.length > 0 ? sm.sets : [{ a: 0, b: 0 }];
        const curSet = sets[sets.length - 1] || { a: 0, b: 0 };
        const ev = sm ? evaluateSubMatch(sm, config) : { winsA: 0, winsB: 0 };
        return `
            <div class="ppa-scorebug">
                <div class="ppa-banner-top">VACIF PICKLE BEER 2026</div>
                <div class="ppa-main-box">
                    <div class="ppa-logo-col"><span class="ppa-logo-text">VaciF</span></div>
                    <div class="ppa-rows-col">
                        <div class="ppa-scorebug-row">
                            <span class="ppa-team-bar" style="background:${escapeHtml(sides.teamA?.color || '#2563EB')};"></span>
                            <span class="ppa-player-names">${escapeHtml(nameA)}</span>
                            <span class="ppa-pts tabular">${Number(curSet.a) || 0}</span>
                            ${sets.length > 1 ? `<span class="ppa-sets-col tabular">${ev.winsA}</span>` : ''}
                        </div>
                        <div class="ppa-scorebug-row">
                            <span class="ppa-team-bar" style="background:${escapeHtml(sides.teamB?.color || '#10B981')};"></span>
                            <span class="ppa-player-names">${escapeHtml(nameB)}</span>
                            <span class="ppa-pts tabular">${Number(curSet.b) || 0}</span>
                            ${sets.length > 1 ? `<span class="ppa-sets-col tabular">${ev.winsB}</span>` : ''}
                        </div>
                    </div>
                </div>
            </div>
        `;
    };

    const multiCourtHtml = activeCourtsList.map(({ code, activeStream, targetTm, activeSub }) => {
        const isLiveStream = activeStream?.status === 'live';
        return `
            <a href="#tv/court/${escapeHtml(code)}" class="tv-multi-card" data-tv-multi-court="${escapeHtml(code)}" data-stream-id="${escapeHtml(activeStream?.id || '')}">
                <div class="tv-multi-stage">
                    <video id="tv-live-video-${escapeHtml(code)}" class="tv-live-video" data-tv-court="${escapeHtml(code)}" autoplay playsinline muted></video>
                    <div id="tv-video-placeholder-${escapeHtml(code)}" class="tv-video-placeholder ${isLiveStream ? 'hidden' : ''}">
                        <div class="tv-placeholder-badge">COURT ${escapeHtml(code)}</div>
                        <div class="tv-placeholder-title">${isLiveStream ? 'Đang kết nối luồng camera...' : 'Đang chờ tín hiệu Camera từ sân'}</div>
                    </div>
                    <div class="tv-multi-overlay-bug" data-tv-bug-court="${escapeHtml(code)}">
                        ${targetTm ? renderPpaBugForCourt(code, activeStream, targetTm, activeSub) : ''}
                    </div>
                </div>
            </a>
        `;
    }).join('');

    const contentHtml = activeCourtsList.length > 0
        ? `<div class="tv-multi-grid tv-live-grid">${multiCourtHtml}</div>`
        : `
            <div class="card card-pad tv-empty-card">
                <div class="tv-empty-title">Hiện chưa có trận nào đang thi đấu LIVE</div>
                <p class="section-sub" style="margin:6px 0 14px;">Các sân đang thi đấu hoặc phát livestream sẽ tự động hiển thị tại đây theo thời gian thực.</p>
                <button type="button" class="button" data-action="toggle-tv-mode">Quay lại Bảng chính</button>
            </div>
        `;

    return `
        <section class="tv-shell tv-multi-shell">
            <div class="tv-topbar">
                <div class="tv-topbar-info">
                    <div class="tv-topbar-meta">
                        <span class="tag tag-status-live"><span class="pulse-dot"></span>TV Mode</span>
                        <span class="tv-live-count">${activeCourtsList.length} sân đang Live</span>
                    </div>
                    <h1 class="tv-title">${escapeHtml(state.tournament.name)}</h1>
                </div>
                <div class="tv-topbar-actions">
                    <button type="button" class="smallbtn" data-action="tv-unmute-video">Bật tiếng</button>
                    <button type="button" class="smallbtn icon-only" data-action="refresh-data" title="Làm mới tỉ số" aria-label="Làm mới tỉ số">${refreshIcon}</button>
                    <button type="button" class="smallbtn tv-btn-exit" data-action="toggle-tv-mode">Thoát TV</button>
                </div>
            </div>

            ${contentHtml}
        </section>
    `;
}

export function renderTeamMatchDetailModal(matchId, state, isAdmin = false) {
    const config = normalizeConfig(state?.tournament?.config);
    const tm = (state?.teamMatches || []).find((m) => m.id === matchId);
    if (!tm) return '';

    const teamsMap = new Map((state?.teams || []).map((t) => [t.id, t]));
    const pairsMap = new Map((state?.teamPairs || []).map((p) => [p.id, p]));
    const context = { teamsMap, pairsMap, subMatches: state?.subMatches || [], config };
    const { teamA, teamB } = resolveTeamMatchDisplaySides(tm, teamsMap, state?.subMatches);
    if (!teamA || !teamB) return '';

    const evalTm = evaluateTeamMatch(tm, state?.subMatches || [], config);
    const matchCourts = getTeamMatchCourts(evalTm.subMatches, tm);
    const metaText = [
        tm.round_name,
        matchCourts.join(' · '),
        formatScheduleRaw(tm.scheduled_time)
    ].filter(Boolean).join(' · ');

    const fullCardHtml = renderTeamMatchCard(tm, context, isAdmin, { compactSummary: false });
    const tmRecordings = (state?.matchRecordings || []).filter((r) => r.team_match_id === tm.id);
    const recordingsHtml = renderMatchRecordingsSection(tmRecordings, isAdmin);

    return `
        <div class="modal-backdrop" data-action="close-modal">
            <div class="modal-card wide match-detail-modal-card">
                <div class="modal-header match-detail-modal-header">
                    <div style="min-width:0;">
                        <h3 class="modal-title">${escapeHtml(teamA.name)} vs ${escapeHtml(teamB.name)}</h3>
                        <div class="section-sub">${escapeHtml(metaText)}</div>
                    </div>
                    <button type="button" class="modal-close" data-action="close-modal" aria-label="Đóng">✕</button>
                </div>
                <div class="modal-body match-detail-modal-body">
                    ${recordingsHtml}
                    ${fullCardHtml}
                </div>
            </div>
        </div>
    `;
}

export function renderTeamDetailModal(teamId, state) {
    const config = normalizeConfig(state.tournament?.config);
    const team = (state.teams || []).find((t) => t.id === teamId);
    if (!team) return '';

    const standings = calculateStandings(state.teams, state.teamMatches, state.subMatches, config);
    const standing = standings.find((r) => r.team.id === teamId);
    const pairStats = calculatePairStats(state.teamPairs, state.teamMatches, state.subMatches, config);
    const teamsMap = new Map((state.teams || []).map((t) => [t.id, t]));

    const pairs = (state.teamPairs || [])
        .filter((p) => p.team_id === teamId)
        .sort((a, b) => a.level_index - b.level_index);

    const matches = (state.teamMatches || [])
        .filter((tm) => tm.team_a_id === teamId || tm.team_b_id === teamId)
        .sort((a, b) => (a.round_number ?? 1) - (b.round_number ?? 1));

    const pairsHtml = pairs.map((p) => {
        const st = pairStats.get(p.id) || { wins: 0, losses: 0, pointDiff: 0 };
        const lvl = config.levelNames[p.level_index - 1] || `Level ${p.level_index}`;
        const p1 = String(p.player_1 || '').trim();
        const p2 = String(p.player_2 || '').trim();
        const players = p1 ? `${p1}${p2 ? ` - ${p2}` : ' - ? (Partner linh hoạt)'}` : '';
        return `
            <div class="lineup-item">
                <div>
                    <div class="lineup-level">${escapeHtml(lvl)} · ${escapeHtml(p.pair_label)}</div>
                    <div class="lineup-names">${escapeHtml(players || 'Chưa nhập tên')}</div>
                </div>
                <div class="lineup-stat tabular">${st.wins}W-${st.losses}L · HS ${formatSigned(st.pointDiff)}</div>
            </div>
        `;
    }).join('');

    const matchesHtml = matches.map((tm) => {
        const ev = evaluateTeamMatch(tm, state.subMatches, config);
        const isA = tm.team_a_id === teamId;
        const opp = teamsMap.get(isA ? tm.team_b_id : tm.team_a_id);
        const myWins = isA ? ev.subWinsA : ev.subWinsB;
        const oppWins = isA ? ev.subWinsB : ev.subWinsA;
        const won = (isA && ev.winner === 'A') || (!isA && ev.winner === 'B');
        const lost = (isA && ev.winner === 'B') || (!isA && ev.winner === 'A');
        const badge = ev.effectiveStatus === 'completed'
            ? (won ? '<span class="tag tag-status-completed">Thắng</span>' : (lost ? '<span class="tag tag-status-live">Thua</span>' : '<span class="tag tag-round">Hòa</span>'))
            : getStatusBadgeHtml(ev.effectiveStatus);

        return `
            <div class="lineup-item">
                <div>
                    <div class="lineup-level">${escapeHtml(tm.round_name)} ${tm.court ? `· ${escapeHtml(tm.court)}` : ''}</div>
                    <div class="lineup-names">vs ${escapeHtml(opp?.name || 'TBD')}</div>
                </div>
                <div style="display:flex;align-items:center;gap:10px;">
                    <strong class="tabular" style="font-size:18px;">${myWins} : ${oppWins}</strong>
                    ${badge}
                </div>
            </div>
        `;
    }).join('');

    return `
        <div class="modal-backdrop" data-action="close-modal">
            <div class="modal-card wide">
                <div class="modal-header" style="background:var(--tint);">
                    <div style="display:flex;align-items:center;gap:10px;">
                        <span class="team-code-dot" style="background:${escapeHtml(team.color)}">${escapeHtml(team.code)}</span>
                        <div>
                            <h3 class="modal-title">${escapeHtml(team.name)}</h3>
                            <div class="section-sub">Hạng #${standing?.rank ?? '-'} · ${standing?.teamMatchWins ?? 0} Team Match thắng</div>
                        </div>
                    </div>
                    <button type="button" class="modal-close" data-action="close-modal" aria-label="Đóng">✕</button>
                </div>
                <div class="modal-body">
                    <h4 style="margin:0 0 6px;font-size:12.5px;text-transform:uppercase;letter-spacing:0.8px;color:var(--accent);">Đội hình cố định</h4>
                    <div style="margin-bottom:20px;">
                        ${pairsHtml}
                    </div>

                    <h4 style="margin:0 0 6px;font-size:12.5px;text-transform:uppercase;letter-spacing:0.8px;color:var(--accent);">Lịch sử &amp; Lịch đối đầu</h4>
                    <div>
                        ${matchesHtml || '<div class="section-sub">Chưa có trận đấu.</div>'}
                    </div>
                </div>
            </div>
        </div>
    `;
}

function formatRallyClock(isoStr) {
    if (!isoStr) return '';
    try {
        return new Date(isoStr).toLocaleTimeString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        });
    } catch {
        return '';
    }
}

function buildSetScoreTimelineSvg(timeline, { colorA, colorB, labelA, labelB, targetPts }) {
    if (!Array.isArray(timeline) || timeline.length <= 1) return '';
    const w = 360;
    const h = 114;
    const padL = 26;
    const padR = 10;
    const padT = 12;
    const padB = 18;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const maxScoreInLog = timeline.reduce((mx, pt) => Math.max(mx, pt.a, pt.b), 0);
    const maxY = Math.max(Number(targetPts) || 11, maxScoreInLog + 1, 5);
    const maxN = Math.max(1, timeline.length - 1);

    const toX = (idx) => (padL + (idx / maxN) * plotW).toFixed(1);
    const toY = (val) => (padT + plotH - (Math.min(maxY, Math.max(0, val)) / maxY) * plotH).toFixed(1);

    const ptsA = timeline.map((pt, i) => `${toX(i)},${toY(pt.a)}`).join(' ');
    const ptsB = timeline.map((pt, i) => `${toX(i)},${toY(pt.b)}`).join(' ');
    const last = timeline[timeline.length - 1];
    const targetY = targetPts > 0 && targetPts <= maxY ? toY(targetPts) : null;

    return `
        <div class="history-chart-card">
            <div class="history-chart-head">
                <span>Tiến trình điểm số</span>
                <div class="history-chart-legend">
                    <span><i style="background:${escapeHtml(colorA)}"></i>${escapeHtml(labelA)} (${last.a})</span>
                    <span><i style="background:${escapeHtml(colorB)}"></i>${escapeHtml(labelB)} (${last.b})</span>
                </div>
            </div>
            <svg viewBox="0 0 ${w} ${h}" class="history-svg" role="img" aria-label="Biểu đồ tiến trình điểm">
                <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#d5e2dc" stroke-width="1" />
                <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#d5e2dc" stroke-width="1" />
                ${targetY ? `<line x1="${padL}" y1="${targetY}" x2="${w - padR}" y2="${targetY}" stroke="#cbd5e1" stroke-dasharray="3 3" stroke-width="1" />` : ''}
                ${targetY ? `<text x="4" y="${Number(targetY) + 3}" font-size="9" fill="#64748b" font-weight="700">${targetPts}</text>` : ''}
                <text x="8" y="${padT + plotH}" font-size="9" fill="#94a3b8" font-weight="700">0</text>
                <text x="${w - padR}" y="${h - 4}" text-anchor="end" font-size="9" fill="#94a3b8" font-weight="600">${maxN} lượt</text>
                <polyline fill="none" stroke="${escapeHtml(colorA)}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="${ptsA}" />
                <polyline fill="none" stroke="${escapeHtml(colorB)}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="${ptsB}" />
                <circle cx="${toX(timeline.length - 1)}" cy="${toY(last.a)}" r="3.4" fill="${escapeHtml(colorA)}" />
                <circle cx="${toX(timeline.length - 1)}" cy="${toY(last.b)}" r="3.4" fill="${escapeHtml(colorB)}" />
            </svg>
        </div>
    `;
}

export function renderSubMatchHistoryModal(subId, state, options = {}) {
    const config = normalizeConfig(state?.tournament?.config);
    const sm = (state?.subMatches || []).find((x) => x.id === subId);
    if (!sm) return '';

    const tm = (state?.teamMatches || []).find((x) => x.id === sm.team_match_id);
    const teamsMap = new Map((state?.teams || []).map((t) => [t.id, t]));
    const pairsMap = new Map((state?.teamPairs || []).map((p) => [p.id, p]));
    const sides = tm ? resolveTeamMatchDisplaySides(tm, teamsMap, state?.subMatches) : { teamA: null, teamB: null };
    const teamA = sides.teamA;
    const teamB = sides.teamB;
    const pairA = resolveSubMatchPairPlayers(sm, sm.pair_a_id ? pairsMap.get(sm.pair_a_id) : null, 'a');
    const pairB = resolveSubMatchPairPlayers(sm, sm.pair_b_id ? pairsMap.get(sm.pair_b_id) : null, 'b');

    const ev = evaluateSubMatch(sm, config);
    const sets = Array.isArray(sm.sets) && sm.sets.length > 0 ? sm.sets : [{ a: 0, b: 0 }];
    const curSetIdx = Math.max(0, Math.min(sets.length - 1, Number(options.setIdx) || 0));
    const filterMode = options.filter === 'scored' ? 'scored' : 'all';
    const sortDesc = Boolean(options.sortDesc);

    const setStats = normalizeSetPlayerStats(sm.format_override?.setPlayerStats, sets.length);
    const setLogsAll = normalizeSetRallyLogs(sm.format_override?.setRallyLogs, sets.length);
    const activeSetScore = sets[curSetIdx] || { a: 0, b: 0 };
    const activeSetEval = ev.sets[curSetIdx] || {};
    const activeStats = setStats[curSetIdx] || {};
    const activeLogs = setLogsAll[curSetIdx] || [];
    const summary = summarizeSetRallyLog(activeLogs);

    const levelName = resolveSubMatchDivisionLabel(sm, config, pairA, pairB);
    const pairACode = pairA?.pair_label || `${teamA?.code || 'A'}${sm.level_index}`;
    const pairBCode = pairB?.pair_label || `${teamB?.code || 'B'}${sm.level_index}`;
    const renderPairLines = (pair, fallbackCode) => {
        const p1 = String(pair?.player_1 || '').trim();
        const p2 = String(pair?.player_2 || '').trim();
        if (!p1 && !p2) {
            return `<strong class="history-player-line">${escapeHtml(fallbackCode)}</strong>`;
        }
        return [
            p1 ? `<strong class="history-player-line">${escapeHtml(p1)}</strong>` : '',
            p2 ? `<strong class="history-player-line">${escapeHtml(p2)}</strong>` : ''
        ].filter(Boolean).join('');
    };
    const pairALinesHtml = renderPairLines(pairA, pairACode);
    const pairBLinesHtml = renderPairLines(pairB, pairBCode);
    const colorA = teamA?.color || '#2563EB';
    const colorB = teamB?.color || '#E05328';

    const playerNameBySlot = new Map([
        ['a1', pairA?.player_1 || `${pairACode} · Người chơi 1`],
        ['a2', pairA?.player_2 || `${pairACode} · Người chơi 2`],
        ['b1', pairB?.player_1 || `${pairBCode} · Người chơi 1`],
        ['b2', pairB?.player_2 || `${pairBCode} · Người chơi 2`]
    ]);

    const setTabsHtml = sets.map((s, idx) => {
        const count = (setLogsAll[idx] || []).length;
        const winCls = ev.sets[idx]?.winner ? 'has-winner' : '';
        return `
            <button type="button" class="history-set-tab ${idx === curSetIdx ? 'active' : ''} ${winCls}" data-action="switch-history-set" data-set-idx="${idx}">
                Set ${idx + 1} <span class="tabular">(${Number(s.a) || 0}–${Number(s.b) || 0})</span>${count > 0 ? `<small>${count}</small>` : ''}
            </button>
        `;
    }).join('');

    const playerRowsMeta = [
        ...(pairA?.player_1 || activeStats.a1?.points || activeStats.a1?.errors ? [{ slot: 'a1', side: 'A', pair: pairACode, color: colorA }] : []),
        ...(pairA?.player_2 || activeStats.a2?.points || activeStats.a2?.errors ? [{ slot: 'a2', side: 'A', pair: pairACode, color: colorA }] : []),
        ...(pairB?.player_1 || activeStats.b1?.points || activeStats.b1?.errors ? [{ slot: 'b1', side: 'B', pair: pairBCode, color: colorB }] : []),
        ...(pairB?.player_2 || activeStats.b2?.points || activeStats.b2?.errors ? [{ slot: 'b2', side: 'B', pair: pairBCode, color: colorB }] : [])
    ];

    const boxScoreHtml = playerRowsMeta.map((m) => {
        const st = activeStats[m.slot] || { points: 0, errors: 0 };
        const name = playerNameBySlot.get(m.slot) || m.slot;
        return `
            <div class="history-box-player">
                <div class="history-box-name">
                    <span class="history-dot" style="background:${escapeHtml(m.color)}"></span>
                    <strong>${escapeHtml(name)}</strong>
                    <span class="history-pair-tag">${escapeHtml(m.pair)}</span>
                </div>
                <div class="history-box-metrics tabular">
                    <span class="history-metric pts">+${st.points} công</span>
                    <span class="history-metric def">+${st.errors} thủ</span>
                </div>
            </div>
        `;
    }).join('');

    const chartHtml = buildSetScoreTimelineSvg(summary.timeline, {
        colorA,
        colorB,
        labelA: pairACode,
        labelB: pairBCode,
        targetPts: ev.effectiveConfig.pointsPerSet || 11
    });

    const filteredLogs = filterMode === 'scored' ? activeLogs.filter((e) => e.scored) : activeLogs;
    const orderedLogs = sortDesc ? [...filteredLogs].reverse() : filteredLogs;

    const rallyRowsHtml = orderedLogs.map((e) => {
        const sName = playerNameBySlot.get(e.sSlot) || e.sSlot;
        const rName = playerNameBySlot.get(e.rSlot) || e.rSlot;
        const aName = e.aSlot ? (playerNameBySlot.get(e.aSlot) || e.aSlot) : sName;
        const sPair = e.sSide === 'a' ? pairACode : pairBCode;
        const sColor = e.sSide === 'a' ? colorA : colorB;
        const sCourt = e.sPos === 1 ? 'Phải' : 'Trái';
        const rCourt = e.rPos === 1 ? 'Phải' : 'Trái';
        const clock = formatRallyClock(e.ts);

        const shiftTag = e.sideOut
            ? '<span class="history-shift-pill is-sideout">⇄ Đổi giao</span>'
            : `<span class="history-shift-pill">→ Phát ${e.nextTurn}</span>`;

        let badgeCls = 'is-point';
        let badgeTxt = '+1 Tấn công';
        let actionDesc = `${aName} tấn công chính xác`;
        let shiftHtml = '';

        if (e.outcome === 'server-ace') {
            badgeTxt = 'Ace +1';
            actionDesc = `${sName} phát ăn điểm trực tiếp`;
        } else if (e.outcome === 'server-attack' || e.outcome === 'partner-attack') {
            badgeTxt = '+1 Tấn công';
            actionDesc = `${aName} tấn công chính xác`;
        } else if (e.outcome === 'recv1-defense' || e.outcome === 'recv2-defense' || e.outcome === 'receiver-win') {
            badgeCls = 'is-recv';
            badgeTxt = '+1 Phòng thủ';
            actionDesc = `${e.aSlot ? aName : rName} phòng thủ thành công`;
            shiftHtml = shiftTag;
        } else if (e.outcome === 'serve-fault') {
            badgeCls = 'is-fault';
            badgeTxt = 'Đổi lượt';
            actionDesc = `${sName} phát hỏng / tấn công lỗi`;
            shiftHtml = shiftTag;
        } else if (e.outcome === 'receiver-error') {
            actionDesc = `${rName} đỡ hỏng`;
        } else if (e.outcome === 'server-out') {
            badgeCls = 'is-fault';
            badgeTxt = 'Mất lượt';
            actionDesc = `${sName} phát hỏng / Out`;
            shiftHtml = shiftTag;
        }

        const scoreACls = e.scored && e.sSide === 'a' ? 'is-scored' : '';
        const scoreBCls = e.scored && e.sSide === 'b' ? 'is-scored' : '';

        return `
            <div class="history-rally-item ${e.sideOut ? 'has-sideout' : ''}">
                <div class="history-rally-left">
                    <span class="history-turn-num tabular">#${e.n}</span>
                    ${e.call ? `<span class="history-call-pill tabular">${escapeHtml(e.call)}</span>` : ''}
                    ${clock ? `<span class="history-clock tabular">${escapeHtml(clock)}</span>` : ''}
                </div>
                <div class="history-rally-body">
                    <div class="history-rally-matchup">
                        <span class="history-pair-dot" style="background:${escapeHtml(sColor)}"></span>
                        <strong>${escapeHtml(sPair)} · ${escapeHtml(sName)}</strong>
                        <span class="history-pos-chip">#${e.sPos} ${sCourt} · Phát ${e.turn}</span>
                        <span class="history-arrow">→</span>
                        <span>${escapeHtml(rName)}</span>
                        <span class="history-pos-chip">#${e.rPos} ${rCourt}</span>
                    </div>
                    <div class="history-rally-outcome">
                        <span class="history-out-badge ${badgeCls}">${badgeTxt}</span>
                        <span class="history-out-desc">${escapeHtml(actionDesc)}</span>
                        ${shiftHtml}
                    </div>
                </div>
                <div class="history-rally-score tabular">
                    <span class="${scoreACls}">${e.a}</span>
                    <span>:</span>
                    <span class="${scoreBCls}">${e.b}</span>
                </div>
            </div>
        `;
    }).join('');

    const winLabel = activeSetEval.winner === 'A'
        ? `<span class="history-win-pill">🏆 ${escapeHtml(pairACode)} thắng</span>`
        : (activeSetEval.winner === 'B'
            ? `<span class="history-win-pill">🏆 ${escapeHtml(pairBCode)} thắng</span>`
            : '');

    const subHeaderMeta = [tm?.round_name, levelName, tm?.court].filter(Boolean).join(' · ');
    const isRowAWin = activeSetEval.winner === 'A';
    const isRowBWin = activeSetEval.winner === 'B';

    const backToMatchBtn = options.returnToMatchId
        ? `<button type="button" class="history-back-btn" data-action="view-match-detail" data-match-id="${escapeHtml(options.returnToMatchId)}">&larr; Quay lại trận đấu</button>`
        : '';

    const subRecordings = (state?.matchRecordings || []).filter(
        (r) => r.sub_match_id === sm.id || (!r.sub_match_id && r.team_match_id === sm.team_match_id)
    );
    const subRecordingsHtml = renderMatchRecordingsSection(subRecordings, Boolean(options.isAdmin));

    return `
        <div class="modal-backdrop" data-action="close-modal">
            <div class="modal-card wide history-modal-card">
                <div class="modal-header history-modal-header">
                    <div style="min-width:0;">
                        ${backToMatchBtn}
                        <h3 class="modal-title">Chi Tiết Diễn Biến Từng Lượt</h3>
                        <div class="section-sub">${escapeHtml(subHeaderMeta)}</div>
                    </div>
                    <button type="button" class="modal-close" data-action="close-modal" aria-label="Đóng">✕</button>
                </div>
                <div class="modal-body history-modal-body">
                    <div class="history-set-tabs" role="tablist">
                        ${setTabsHtml}
                    </div>

                    <div class="history-hero-card">
                        <div class="history-hero-side ${isRowAWin ? 'is-winner' : (isRowBWin ? 'is-loser' : '')}">
                            <span class="history-hero-code" style="background:${escapeHtml(colorA)}">${escapeHtml(pairACode)}</span>
                            <div class="history-hero-players">
                                ${pairALinesHtml}
                            </div>
                        </div>
                        <div class="history-hero-center">
                            <div class="history-hero-score tabular">
                                <span class="${isRowAWin ? 'is-winner' : ''}">${Number(activeSetScore.a) || 0}</span>
                                <span class="history-hero-sep">:</span>
                                <span class="${isRowBWin ? 'is-winner' : ''}">${Number(activeSetScore.b) || 0}</span>
                            </div>
                            ${winLabel}
                        </div>
                        <div class="history-hero-side right ${isRowBWin ? 'is-winner' : (isRowAWin ? 'is-loser' : '')}">
                            <span class="history-hero-code" style="background:${escapeHtml(colorB)}">${escapeHtml(pairBCode)}</span>
                            <div class="history-hero-players">
                                ${pairBLinesHtml}
                            </div>
                        </div>
                    </div>

                    ${activeLogs.length > 0 ? `
                        <div class="history-kpi-grid">
                            <div class="history-kpi-cell"><span>Lượt bóng</span><strong class="tabular">${summary.totalRallies}</strong></div>
                            <div class="history-kpi-cell"><span>Đổi giao</span><strong class="tabular">${summary.sideOuts}</strong></div>
                            <div class="history-kpi-cell"><span>Chuỗi ${escapeHtml(pairACode)}</span><strong class="tabular" style="color:${escapeHtml(colorA)};">+${summary.maxRunA}</strong></div>
                            <div class="history-kpi-cell"><span>Chuỗi ${escapeHtml(pairBCode)}</span><strong class="tabular" style="color:${escapeHtml(colorB)};">+${summary.maxRunB}</strong></div>
                        </div>
                        ${chartHtml}
                    ` : ''}

                    ${boxScoreHtml ? `
                        <div class="history-box-section">
                            <div class="history-section-label">Thống kê cá nhân Set ${curSetIdx + 1}</div>
                            <div class="history-box-grid">${boxScoreHtml}</div>
                        </div>
                    ` : ''}

                    ${subRecordingsHtml}
                    <div class="history-feed-section">
                        <div class="history-feed-head">
                            <span class="history-section-label">Nhật ký từng pha bóng</span>
                            ${activeLogs.length > 0 ? `
                                <div class="history-feed-controls">
                                    <button type="button" class="history-ctrl-btn ${filterMode === 'all' ? 'active' : ''}" data-action="history-filter" data-filter="all">Tất cả (${activeLogs.length})</button>
                                    <button type="button" class="history-ctrl-btn ${filterMode === 'scored' ? 'active' : ''}" data-action="history-filter" data-filter="scored">Ghi điểm (${summary.scoringRallies})</button>
                                    <button type="button" class="history-ctrl-btn" data-action="history-sort">${sortDesc ? 'Mới nhất ↑' : 'Từ đầu ↓'}</button>
                                </div>
                            ` : ''}
                        </div>
                        <div class="history-rally-list">
                            ${rallyRowsHtml || '<div class="history-empty">Chưa có nhật ký từng pha bóng cho Set này. Khi Admin bấm các nút kết quả pha bóng (Tấn công chính xác / Đỡ hỏng / Phát hỏng / Phòng thủ thành công), hệ thống sẽ tự động lưu chi tiết từng lượt tại đây.</div>'}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;
}

/**
 * Google-Form-style standalone pre-registration page rendered only via ?register=1.
 * Keeps submitted lists strictly hidden from public/anonymous visitors.
 */
export function renderRegisterPage(tournament, options = {}) {
    const config = normalizeConfig(tournament?.config);
    const title = tournament?.name || 'VaciF PickleBeer 2026 Team League';
    const {
        submittedReceipt = null,
        errorMessage = '',
        submitting = false
    } = options;

    const backRowHtml = `
        <div class="reg-back-row">
            <a href="./" class="reg-back-link">&larr; Về trang giải đấu</a>
        </div>
    `;

    const headerCardHtml = `
        ${backRowHtml}
        <div class="reg-card reg-header-card">
            <div class="reg-banner-strip"></div>
            <div class="reg-header-body">
                <div class="eyebrow" style="margin-bottom:8px;">
                    <span>VACIF · PICKLEBEER 2026</span>
                    <span class="reg-status-pill ${config.registrationOpen ? 'is-open' : 'is-closed'}"><span class="reg-status-dot"></span>${config.registrationOpen ? 'Đang mở đăng ký' : 'Đã đóng đăng ký'}</span>
                </div>
                <h1 class="reg-title">Đăng Ký Tham Gia Giải</h1>
                <p class="reg-desc">
                    <strong>${escapeHtml(title)}</strong> — Thông tin đăng ký để BTC ghi nhận số lượng tham gia và tiến hành quay cặp đấu, phân đội theo từng phân hạng (Level 1 - 2 - 3).
                </p>
                <div class="reg-required-note"><span class="reg-req">*</span> Biểu thị câu hỏi bắt buộc</div>
            </div>
        </div>
    `;

    if (!config.registrationOpen) {
        return `
            <section class="reg-shell">
                ${headerCardHtml}
                <div class="reg-card reg-q-card">
                    <h2 style="margin:0 0 8px;font-size:18px;">Biểu mẫu đăng ký đã tạm đóng</h2>
                    <p class="section-sub" style="margin:0;">
                        BTC đã ngừng nhận đơn đăng ký cho giải đấu này. Vui lòng liên hệ trực tiếp BTC nếu cần bổ sung danh sách.
                    </p>
                </div>
            </section>
        `;
    }

    if (submittedReceipt) {
        return `
            <section class="reg-shell">
                ${headerCardHtml}
                <div class="reg-card reg-q-card reg-success-card">
                    <div class="reg-success-badge">✓ Đã ghi nhận đăng ký</div>
                    <h2 style="margin:8px 0 6px;font-size:20px;">Cảm ơn bạn đã đăng ký!</h2>
                    <p class="section-sub" style="margin:0 0 16px;">
                        Thông tin của bạn đã được ghi nhận để BTC thống kê số lượng, quay cặp đấu và phân đội theo Level.
                    </p>
                    <div class="reg-receipt-box">
                        <div class="reg-receipt-row"><span>Họ và tên</span><strong>${escapeHtml(submittedReceipt.full_name)}</strong></div>
                        <div class="reg-receipt-row"><span>Tên thi đấu</span><strong>${escapeHtml(String(submittedReceipt.display_name || '').trim() || submittedReceipt.full_name)}</strong></div>
                        <div class="reg-receipt-row"><span>Trình độ (Tự đánh giá)</span><strong>${escapeHtml(submittedReceipt.skill_level)}</strong></div>
                    </div>
                </div>
            </section>
        `;
    }

    const skillRadiosHtml = SKILL_LEVEL_OPTIONS.map((opt, idx) => `
        <label class="reg-radio-item">
            <input type="radio" name="skill_level" value="${escapeHtml(opt)}" ${idx === 0 ? 'required' : ''}>
            <span>${escapeHtml(opt)}</span>
        </label>
    `).join('');

    return `
        <section class="reg-shell">
            ${headerCardHtml}
            <form id="player-registration-form" class="reg-form-stack">
                ${errorMessage ? `<div class="alert alert-error">${escapeHtml(errorMessage)}</div>` : ''}

                <div class="reg-card reg-q-card">
                    <label class="reg-q-label" for="reg-full-name">Họ và tên <span class="reg-req">*</span></label>
                    <input id="reg-full-name" name="full_name" type="text" class="form-input" required maxlength="80" placeholder="" autocomplete="name">
                </div>

                <div class="reg-card reg-q-card">
                    <label class="reg-q-label" for="reg-display-name">Tên thi đấu</label>
                    <input id="reg-display-name" name="display_name" type="text" class="form-input" maxlength="40" placeholder="Để trống nếu dùng họ và tên">
                </div>

                <div class="reg-card reg-q-card">
                    <div class="reg-q-label">Trình độ (Tự đánh giá) <span class="reg-req">*</span></div>
                    <div class="reg-radio-list">
                        ${skillRadiosHtml}
                    </div>
                </div>

                <div class="reg-submit-bar">
                    <button type="submit" class="btn btn-primary reg-submit-btn" ${submitting ? 'disabled' : ''}>${submitting ? 'Đang gửi...' : 'Đăng Ký'}</button>
                    <button type="reset" class="link-btn" data-action="reset-register-form">Xóa hết câu trả lời</button>
                </div>
            </form>
        </section>
    `;
}
