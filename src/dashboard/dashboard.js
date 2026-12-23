(function () {
  'use strict';

  const {
    STORAGE_KEYS,
    SAFETY_PRESETS,
    DEFAULT_SETTINGS,
    MSG,
    JOB_STATUS
  } = globalThis.IGMConstants;

  const {
    computeRelationshipSets,
    filterUsers,
    filterUnfollowTargets,
    estimateQueueDurationSeconds,
    buildUsersCsv,
    getMonogramInfo,
    getLocalDateKey
  } = globalThis.IGMLogic;

  const PAGE_CHUNK = 100;

  const state = {
    accountsData: {},
    activeAccountId: null,
    whitelistAll: {},
    actionLog: [],
    dailyStats: {},
    settings: { ...DEFAULT_SETTINGS },
    liveStatus: { ok: false, loggedIn: false, viewer: null, job: null },
    activeTab: 'notFollowingBack',
    searchQuery: '',
    hideWhitelisted: false,
    hideVerified: false,
    hidePrivate: false,
    sortBy: 'default',
    selectedIds: new Set(),
    renderLimit: PAGE_CHUNK,
    pendingConfirmTargets: null
  };

  const els = {
    accountSelect: document.getElementById('accountSelect'),
    connectionStatus: document.getElementById('connectionStatus'),
    lastScanLabel: document.getElementById('lastScanLabel'),
    btnScanNow: document.getElementById('btnScanNow'),
    btnStopScan: document.getElementById('btnStopScan'),
    btnOpenSettings: document.getElementById('btnOpenSettings'),
    btnOpenAbout: document.getElementById('btnOpenAbout'),
    btnOpenInstagram: document.getElementById('btnOpenInstagram'),

    kpiNotBack: document.getElementById('kpiNotBack'),
    kpiFollowing: document.getElementById('kpiFollowing'),
    kpiFollowers: document.getElementById('kpiFollowers'),
    kpiMutuals: document.getElementById('kpiMutuals'),
    kpiFans: document.getElementById('kpiFans'),
    kpiWhitelisted: document.getElementById('kpiWhitelisted'),

    jobBanner: document.getElementById('jobBanner'),
    jobBannerTitle: document.getElementById('jobBannerTitle'),
    jobBannerMessage: document.getElementById('jobBannerMessage'),
    jobBannerTimer: document.getElementById('jobBannerTimer'),
    jobBannerProgress: document.getElementById('jobBannerProgress'),
    btnQueuePauseResume: document.getElementById('btnQueuePauseResume'),
    btnQueueStop: document.getElementById('btnQueueStop'),
    alertBanner: document.getElementById('alertBanner'),

    badgeNotBack: document.getElementById('badgeNotBack'),
    badgeMutuals: document.getElementById('badgeMutuals'),
    badgeFans: document.getElementById('badgeFans'),
    badgeFollowing: document.getElementById('badgeFollowing'),
    badgeFollowers: document.getElementById('badgeFollowers'),
    badgeWhitelisted: document.getElementById('badgeWhitelisted'),
    badgeLogs: document.getElementById('badgeLogs'),
    dailyCapPill: document.getElementById('dailyCapPill'),

    listToolbar: document.getElementById('listToolbar'),
    logToolbar: document.getElementById('logToolbar'),
    searchInput: document.getElementById('searchInput'),
    chkHideWhitelisted: document.getElementById('chkHideWhitelisted'),
    chkHideVerified: document.getElementById('chkHideVerified'),
    chkHidePrivate: document.getElementById('chkHidePrivate'),
    sortSelect: document.getElementById('sortSelect'),
    selectionControls: document.getElementById('selectionControls'),
    btnSelectTop25: document.getElementById('btnSelectTop25'),
    btnSelectTop50: document.getElementById('btnSelectTop50'),
    btnSelectAll: document.getElementById('btnSelectAll'),
    btnClearSelection: document.getElementById('btnClearSelection'),
    btnBulkWhitelist: document.getElementById('btnBulkWhitelist'),
    btnExportCsv: document.getElementById('btnExportCsv'),
    btnBulkUnfollow: document.getElementById('btnBulkUnfollow'),
    btnClearLogs: document.getElementById('btnClearLogs'),

    tableStatusStrip: document.getElementById('tableStatusStrip'),
    listContainer: document.getElementById('listContainer'),
    paginationFooter: document.getElementById('paginationFooter'),
    paginationInfo: document.getElementById('paginationInfo'),
    btnShowMore: document.getElementById('btnShowMore'),
    btnShowAll: document.getElementById('btnShowAll'),

    confirmModal: document.getElementById('confirmModal'),
    confirmSummary: document.getElementById('confirmSummary'),
    confirmCount: document.getElementById('confirmCount'),
    confirmSkipped: document.getElementById('confirmSkipped'),
    confirmPreset: document.getElementById('confirmPreset'),
    confirmEta: document.getElementById('confirmEta'),
    confirmDailyRemaining: document.getElementById('confirmDailyRemaining'),
    btnCloseConfirm: document.getElementById('btnCloseConfirm'),
    btnCancelConfirm: document.getElementById('btnCancelConfirm'),
    btnStartBulkConfirmed: document.getElementById('btnStartBulkConfirmed'),

    settingsModal: document.getElementById('settingsModal'),
    presetGrid: document.getElementById('presetGrid'),
    setMinDelaySec: document.getElementById('setMinDelaySec'),
    setMaxDelaySec: document.getElementById('setMaxDelaySec'),
    setBatchSize: document.getElementById('setBatchSize'),
    setCooldownSec: document.getElementById('setCooldownSec'),
    setDailyLimit: document.getElementById('setDailyLimit'),
    setSkipVerified: document.getElementById('setSkipVerified'),
    setFloatingBtn: document.getElementById('setFloatingBtn'),
    btnClearCache: document.getElementById('btnClearCache'),
    btnCloseSettings: document.getElementById('btnCloseSettings'),
    btnCancelSettings: document.getElementById('btnCancelSettings'),
    btnSaveSettings: document.getElementById('btnSaveSettings'),

    aboutModal: document.getElementById('aboutModal'),
    btnCloseAbout: document.getElementById('btnCloseAbout'),
    btnDoneAbout: document.getElementById('btnDoneAbout'),

    toastContainer: document.getElementById('toastContainer')
  };

  function showToast(text, isError = false) {
    const toast = document.createElement('div');
    toast.className = `toast${isError ? ' toast-error' : ''}`;
    toast.textContent = text;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3400);
  }

  function formatRelativeTime(ts) {
    if (!ts) return 'Not scanned yet';
    const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'Last scan: just now';
    if (diffSec < 3600) return `Last scan: ${Math.round(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `Last scan: ${Math.round(diffSec / 3600)}h ago`;
    return `Last scan: ${new Date(ts).toLocaleDateString()}`;
  }

  function formatDuration(seconds) {
    if (seconds < 60) return `~${seconds}s`;
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return secs ? `~${mins}m ${secs}s` : `~${mins}m`;
  }

  function renderAvatar(user) {
    const wrap = document.createElement('div');
    wrap.className = 'avatar';
    const mono = getMonogramInfo(user?.username);
    wrap.style.background = `linear-gradient(135deg, hsl(${mono.hue}, 70%, 48%), hsl(${(mono.hue + 40) % 360}, 75%, 38%))`;

    if (user?.profilePicUrl) {
      const img = document.createElement('img');
      img.src = user.profilePicUrl;
      img.alt = user.username || '';
      img.referrerPolicy = 'no-referrer';
      img.loading = 'lazy';
      img.addEventListener('error', () => {
        wrap.textContent = mono.initials;
      });
      wrap.appendChild(img);
    } else {
      wrap.textContent = mono.initials;
    }
    return wrap;
  }

  function getActiveAccount() {
    if (!state.activeAccountId) return null;
    return state.accountsData[state.activeAccountId] || null;
  }

  function getAccountWhitelist() {
    if (!state.activeAccountId) return [];
    const list = state.whitelistAll[state.activeAccountId];
    return Array.isArray(list) ? list : [];
  }

  function getRelationships() {
    const acc = getActiveAccount();
    if (!acc) return null;
    return computeRelationshipSets(
      acc.followers || [],
      acc.following || [],
      getAccountWhitelist()
    );
  }

  function getTabUsers(rel) {
    if (!rel) return [];
    switch (state.activeTab) {
      case 'notFollowingBack':
        return rel.notFollowingBack;
      case 'mutuals':
        return rel.mutuals;
      case 'fans':
        return rel.fans;
      case 'following':
        return rel.following;
      case 'whitelisted':
        return rel.whitelistedUsers;
      case 'followers':
        return rel.followers;
      default:
        return [];
    }
  }

  function getFilteredTabUsers(rel) {
    return filterUsers(getTabUsers(rel), {
      query: state.searchQuery,
      hideWhitelisted: state.activeTab === 'whitelisted' ? false : state.hideWhitelisted,
      hideVerified: state.hideVerified,
      hidePrivate: state.hidePrivate,
      sortBy: state.sortBy
    });
  }

  function isJobBusy(job) {
    if (!job) return false;
    return (
      job.status === JOB_STATUS.SCANNING ||
      job.status === JOB_STATUS.RUNNING_QUEUE ||
      job.status === JOB_STATUS.COOLDOWN ||
      job.status === JOB_STATUS.PAUSED_QUEUE
    );
  }

  function renderHeaderAndKpis(rel) {
    const accountKeys = Object.keys(state.accountsData);
    if (accountKeys.length > 1) {
      els.accountSelect.classList.remove('hidden');
      els.accountSelect.textContent = '';
      for (const id of accountKeys) {
        const acc = state.accountsData[id];
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = acc?.viewer?.username ? `@${acc.viewer.username}` : id;
        if (id === state.activeAccountId) opt.selected = true;
        els.accountSelect.appendChild(opt);
      }
    } else {
      els.accountSelect.classList.add('hidden');
    }

    const viewer = state.liveStatus.viewer || getActiveAccount()?.viewer;
    if (state.liveStatus.ok && state.liveStatus.loggedIn && viewer) {
      els.connectionStatus.textContent = `@${viewer.username} connected`;
      els.connectionStatus.className = 'status-pill status-ok';
      els.alertBanner.classList.add('hidden');
    } else if (state.liveStatus.ok && !state.liveStatus.loggedIn) {
      els.connectionStatus.textContent = 'Instagram sign-in needed';
      els.connectionStatus.className = 'status-pill status-warn';
      els.alertBanner.textContent =
        'Your Instagram tab is open, but you appear logged out. Sign in on instagram.com to scan or unfollow.';
      els.alertBanner.className = 'alert-banner';
    } else {
      els.connectionStatus.textContent = 'Open instagram.com to act';
      els.connectionStatus.className = 'status-pill status-muted';
      els.alertBanner.textContent =
        'Tip: Keep an instagram.com tab open and signed in so IG Orbit can scan followers and run safe unfollows.';
      els.alertBanner.className = 'alert-banner';
    }

    const acc = getActiveAccount();
    els.lastScanLabel.textContent = formatRelativeTime(acc?.scannedAt);

    const job = state.liveStatus.job;
    const scanning = job && job.status === JOB_STATUS.SCANNING;
    els.btnScanNow.classList.toggle('hidden', Boolean(scanning));
    els.btnStopScan.classList.toggle('hidden', !scanning);
    els.btnScanNow.disabled = !state.liveStatus.loggedIn || isJobBusy(job);

    if (rel) {
      els.kpiNotBack.textContent = String(rel.stats.notFollowingBackCount);
      els.kpiFollowing.textContent = String(rel.stats.followingCount);
      els.kpiFollowers.textContent = String(rel.stats.followersCount);
      els.kpiMutuals.textContent = String(rel.stats.mutualsCount);
      els.kpiFans.textContent = String(rel.stats.fansCount);
      els.kpiWhitelisted.textContent = String(rel.stats.whitelistedCount);

      els.badgeNotBack.textContent = String(rel.stats.notFollowingBackCount);
      els.badgeMutuals.textContent = String(rel.stats.mutualsCount);
      els.badgeFans.textContent = String(rel.stats.fansCount);
      els.badgeFollowing.textContent = String(rel.stats.followingCount);
      els.badgeFollowers.textContent = String(rel.stats.followersCount);
      els.badgeWhitelisted.textContent = String(rel.stats.whitelistedCount);
    } else {
      els.kpiNotBack.textContent = '—';
      els.kpiFollowing.textContent = viewer?.followingCount ?? '—';
      els.kpiFollowers.textContent = viewer?.followerCount ?? '—';
      els.kpiMutuals.textContent = '—';
      els.kpiFans.textContent = '—';
      els.kpiWhitelisted.textContent = String(getAccountWhitelist().length);
    }

    const accountLogs = state.activeAccountId
      ? state.actionLog.filter((l) => l.accountId === state.activeAccountId)
      : state.actionLog;
    els.badgeLogs.textContent = String(accountLogs.length);

    const todayKey = getLocalDateKey();
    const todayUsed = state.activeAccountId
      ? Number(state.dailyStats[todayKey]?.[state.activeAccountId] || 0)
      : 0;
    els.dailyCapPill.textContent = `Today: ${todayUsed} / ${state.settings.dailyLimit} unfollows`;
  }

  function renderJobBanner() {
    const job = state.liveStatus.job;
    const visibleStatuses = new Set([
      JOB_STATUS.SCANNING,
      JOB_STATUS.RUNNING_QUEUE,
      JOB_STATUS.PAUSED_QUEUE,
      JOB_STATUS.COOLDOWN,
      JOB_STATUS.ERROR_STOPPED
    ]);

    if (!job || !visibleStatuses.has(job.status)) {
      els.jobBanner.classList.add('hidden');
      return;
    }

    els.jobBanner.classList.remove('hidden');
    els.jobBanner.classList.toggle('job-banner-error', job.status === JOB_STATUS.ERROR_STOPPED);
    els.jobBannerMessage.textContent = job.message || '';

    const p = job.progress || {};
    const liveCooldownSec = p.cooldownUntil
      ? Math.max(0, Math.ceil((p.cooldownUntil - Date.now()) / 1000))
      : (p.cooldownRemainingSec || 0);
    const liveNextSec = p.nextActionAt
      ? Math.max(0, Math.ceil((p.nextActionAt - Date.now()) / 1000))
      : (p.nextActionInSec || 0);
    if (job.status === JOB_STATUS.SCANNING) {
      els.jobBannerTitle.textContent = 'Scanning Your Followers & Following…';
      const fetched = (p.followingFetched || 0) + (p.followersFetched || 0);
      const total = (p.followingTotal || 0) + (p.followersTotal || 0);
      const pct = total > 0 ? Math.min(100, Math.round((fetched / total) * 100)) : 20;
      els.jobBannerProgress.style.width = `${pct}%`;
      els.jobBannerTimer.classList.add('hidden');
      els.btnQueuePauseResume.classList.add('hidden');
      els.btnQueueStop.textContent = 'Stop Scan';
    } else if (job.status === JOB_STATUS.ERROR_STOPPED) {
      els.jobBannerTitle.textContent = 'Safety Stop Triggered';
      els.jobBannerProgress.style.width = '100%';
      els.jobBannerTimer.classList.add('hidden');
      els.btnQueuePauseResume.classList.add('hidden');
      els.btnQueueStop.textContent = 'Dismiss';
    } else {
      const total = Math.max(1, p.queueTotal || 1);
      const done = p.queueCompleted || 0;
      const pct = Math.min(100, Math.round((done / total) * 100));
      els.jobBannerProgress.style.width = `${pct}%`;
      els.btnQueuePauseResume.classList.remove('hidden');
      els.btnQueueStop.textContent = 'Stop Queue';

      if (job.status === JOB_STATUS.PAUSED_QUEUE) {
        els.jobBannerTitle.textContent = `Batch Unfollow Paused (${done} / ${total})`;
        els.btnQueuePauseResume.textContent = 'Resume';
        els.jobBannerTimer.classList.add('hidden');
      } else if (job.status === JOB_STATUS.COOLDOWN) {
        els.jobBannerTitle.textContent = `Safety Cooldown Break (${done} / ${total})`;
        els.btnQueuePauseResume.textContent = 'Pause';
        els.jobBannerTimer.textContent = `Resumes in ${liveCooldownSec}s`;
        els.jobBannerTimer.classList.remove('hidden');
      } else {
        els.jobBannerTitle.textContent = `Safe Batch Unfollowing (${done} / ${total})`;
        els.btnQueuePauseResume.textContent = 'Pause';
        if (liveNextSec > 0) {
          els.jobBannerTimer.textContent = `Next in ${liveNextSec}s`;
          els.jobBannerTimer.classList.remove('hidden');
        } else {
          els.jobBannerTimer.classList.add('hidden');
        }
      }
    }
  }

  function renderTabsAndToolbar(filteredUsers) {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
    });

    const isLogs = state.activeTab === 'logs';
    els.listToolbar.classList.toggle('hidden', isLogs);
    els.logToolbar.classList.toggle('hidden', !isLogs);

    if (isLogs) {
      els.paginationFooter.classList.add('hidden');
      return;
    }

    const canUnfollowTab =
      state.activeTab === 'notFollowingBack' ||
      state.activeTab === 'mutuals' ||
      state.activeTab === 'following';
    const isWhitelistTab = state.activeTab === 'whitelisted';
    const isFollowBackTab = state.activeTab === 'fans' || state.activeTab === 'followers';

    els.selectionControls.classList.toggle('hidden', isFollowBackTab);
    els.btnBulkUnfollow.classList.toggle('hidden', !canUnfollowTab);
    els.btnBulkWhitelist.classList.toggle('hidden', isFollowBackTab);

    const selectedCount = state.selectedIds.size;
    els.btnBulkWhitelist.textContent = isWhitelistTab
      ? `Unprotect Selected (${selectedCount})`
      : `Protect Selected (${selectedCount})`;
    els.btnBulkWhitelist.disabled = selectedCount === 0;
    els.btnBulkUnfollow.textContent = `Unfollow Selected (${selectedCount})`;
    els.btnBulkUnfollow.disabled = selectedCount === 0 || !state.liveStatus.loggedIn || isJobBusy(state.liveStatus.job);
    els.btnExportCsv.disabled = filteredUsers.length === 0;
  }

  function renderLogsView() {
    const accountLogs = state.activeAccountId
      ? state.actionLog.filter((l) => l.accountId === state.activeAccountId)
      : state.actionLog;

    els.tableStatusStrip.textContent = `${accountLogs.length} recorded local action(s)`;
    els.listContainer.textContent = '';

    if (!accountLogs.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const h3 = document.createElement('h3');
      h3.textContent = 'No Activity Yet';
      const p = document.createElement('p');
      p.textContent = 'Unfollow or follow actions performed through IG Orbit appear here so you always have a clean audit trail.';
      empty.append(h3, p);
      els.listContainer.appendChild(empty);
      return;
    }

    const slice = accountLogs.slice(0, 200);
    for (const log of slice) {
      const row = document.createElement('div');
      row.className = 'log-row';

      const left = document.createElement('div');
      left.className = 'log-left';

      const statusTag = document.createElement('span');
      statusTag.className = `tag ${log.status === 'success' ? 'tag-protected' : 'tag-verified'}`;
      statusTag.textContent = `${log.action.toUpperCase()} · ${log.status.toUpperCase()}`;

      const handle = document.createElement('a');
      handle.className = 'user-link';
      handle.href = `https://www.instagram.com/${encodeURIComponent(log.username)}/`;
      handle.target = '_blank';
      handle.rel = 'noopener noreferrer';
      handle.textContent = `@${log.username}`;

      left.append(statusTag, handle);
      if (log.errorMessage) {
        const errSpan = document.createElement('span');
        errSpan.className = 'toolbar-info';
        errSpan.textContent = log.errorMessage;
        left.appendChild(errSpan);
      }

      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = new Date(log.timestamp).toLocaleString();

      row.append(left, time);
      els.listContainer.appendChild(row);
    }
  }

  function renderUserList(rel, filteredUsers) {
    els.listContainer.textContent = '';

    if (!rel) {
      els.tableStatusStrip.textContent = 'No scan data loaded yet';
      els.paginationFooter.classList.add('hidden');
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const h3 = document.createElement('h3');
      h3.textContent = 'Scan Your Instagram Account';
      const p = document.createElement('p');
      p.textContent =
        'Make sure you are signed into instagram.com in a browser tab, then click "Scan Followers" above to see who does not follow you back.';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary';
      btn.textContent = state.liveStatus.loggedIn ? 'Start First Scan' : 'Open Instagram';
      btn.addEventListener('click', () => {
        if (state.liveStatus.loggedIn) {
          startScan();
        } else {
          chrome.runtime.sendMessage({ type: MSG.OPEN_INSTAGRAM }).catch(() => {});
        }
      });
      empty.append(h3, p, btn);
      els.listContainer.appendChild(empty);
      return;
    }

    const total = filteredUsers.length;
    const shownCount = Math.min(total, state.renderLimit);
    els.tableStatusStrip.textContent = `Showing ${shownCount} of ${total} matching account(s)${
      state.selectedIds.size ? ` · ${state.selectedIds.size} selected` : ''
    }`;

    if (!total) {
      els.paginationFooter.classList.add('hidden');
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const h3 = document.createElement('h3');
      h3.textContent = 'No matching accounts';
      const p = document.createElement('p');
      p.textContent =
        state.activeTab === 'notFollowingBack' && rel.stats.notFollowingBackCount === 0
          ? 'Awesome — everyone you follow follows you back!'
          : 'Try clearing your search or filter toggles.';
      empty.append(h3, p);
      els.listContainer.appendChild(empty);
      return;
    }

    const visibleSlice = filteredUsers.slice(0, state.renderLimit);
    const frag = document.createDocumentFragment();
    const busy = isJobBusy(state.liveStatus.job);

    for (const user of visibleSlice) {
      const row = document.createElement('div');
      const isSelected = state.selectedIds.has(user.id);
      row.className = `user-row${isSelected ? ' selected' : ''}`;

      const left = document.createElement('div');
      left.className = 'user-left';

      if (state.activeTab !== 'fans' && state.activeTab !== 'followers') {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'row-checkbox';
        cb.checked = isSelected;
        cb.setAttribute('aria-label', `Select @${user.username}`);
        cb.addEventListener('change', () => {
          if (cb.checked) {
            state.selectedIds.add(user.id);
          } else {
            state.selectedIds.delete(user.id);
          }
          renderAll();
        });
        left.appendChild(cb);
      }

      left.appendChild(renderAvatar(user));

      const info = document.createElement('div');
      info.className = 'user-info';

      const handleRow = document.createElement('div');
      handleRow.className = 'user-handle-row';

      const link = document.createElement('a');
      link.className = 'user-link';
      link.href = `https://www.instagram.com/${encodeURIComponent(user.username)}/`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = `@${user.username}`;
      handleRow.appendChild(link);

      if (user.isVerified) {
        const tag = document.createElement('span');
        tag.className = 'tag tag-verified';
        tag.textContent = 'Verified';
        handleRow.appendChild(tag);
      }
      if (user.isPrivate) {
        const tag = document.createElement('span');
        tag.className = 'tag tag-private';
        tag.textContent = 'Private';
        handleRow.appendChild(tag);
      }
      if (user.isWhitelisted) {
        const tag = document.createElement('span');
        tag.className = 'tag tag-protected';
        tag.textContent = 'Protected';
        handleRow.appendChild(tag);
      }
      if (user.followsYou && user.youFollow) {
        const tag = document.createElement('span');
        tag.className = 'tag tag-mutual';
        tag.textContent = 'Mutual';
        handleRow.appendChild(tag);
      }

      info.appendChild(handleRow);

      if (user.fullName) {
        const full = document.createElement('div');
        full.className = 'user-fullname';
        full.textContent = user.fullName;
        info.appendChild(full);
      }

      left.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'user-actions';

      if (state.activeTab !== 'fans' && state.activeTab !== 'followers') {
        const btnProtect = document.createElement('button');
        btnProtect.type = 'button';
        btnProtect.className = `btn btn-sm ${user.isWhitelisted ? 'btn-success' : 'btn-ghost'}`;
        btnProtect.textContent = user.isWhitelisted ? 'Protected' : 'Protect';
        btnProtect.addEventListener('click', () => toggleWhitelist([user.id], !user.isWhitelisted));
        actions.appendChild(btnProtect);
      }

      if (user.youFollow) {
        const btnUnfollow = document.createElement('button');
        btnUnfollow.type = 'button';
        btnUnfollow.className = 'btn btn-sm btn-danger';
        btnUnfollow.textContent = 'Unfollow';
        btnUnfollow.disabled = !state.liveStatus.loggedIn || busy;
        btnUnfollow.addEventListener('click', () => singleUnfollow(user, btnUnfollow));
        actions.appendChild(btnUnfollow);
      } else if (state.activeTab === 'fans' || state.activeTab === 'followers') {
        const btnFollow = document.createElement('button');
        btnFollow.type = 'button';
        btnFollow.className = 'btn btn-sm btn-primary';
        btnFollow.textContent = 'Follow Back';
        btnFollow.disabled = !state.liveStatus.loggedIn || busy;
        btnFollow.addEventListener('click', () => singleFollow(user, btnFollow));
        actions.appendChild(btnFollow);
      }

      row.append(left, actions);
      frag.appendChild(row);
    }

    els.listContainer.appendChild(frag);

    if (total > state.renderLimit) {
      els.paginationFooter.classList.remove('hidden');
      els.paginationInfo.textContent = `Showing ${shownCount} of ${total} accounts`;
    } else {
      els.paginationFooter.classList.add('hidden');
    }
  }

  function renderAll() {
    const rel = getRelationships();
    const filteredUsers = state.activeTab === 'logs' ? [] : getFilteredTabUsers(rel);

    renderHeaderAndKpis(rel);
    renderJobBanner();
    renderTabsAndToolbar(filteredUsers);

    if (state.activeTab === 'logs') {
      renderLogsView();
    } else {
      renderUserList(rel, filteredUsers);
    }
  }

  async function syncStorageState(jobOverride = null, skipLiveCheck = false) {
    const storage = await chrome.storage.local.get([
      STORAGE_KEYS.ACCOUNTS_DATA,
      STORAGE_KEYS.ACTIVE_USER_ID,
      STORAGE_KEYS.WHITELIST,
      STORAGE_KEYS.ACTION_LOG,
      STORAGE_KEYS.DAILY_STATS,
      STORAGE_KEYS.SETTINGS,
      STORAGE_KEYS.JOB_STATE
    ]);

    state.accountsData = storage[STORAGE_KEYS.ACCOUNTS_DATA] || {};
    state.whitelistAll = storage[STORAGE_KEYS.WHITELIST] || {};
    state.actionLog = Array.isArray(storage[STORAGE_KEYS.ACTION_LOG])
      ? storage[STORAGE_KEYS.ACTION_LOG]
      : [];
    state.dailyStats = storage[STORAGE_KEYS.DAILY_STATS] || {};
    state.settings = { ...DEFAULT_SETTINGS, ...(storage[STORAGE_KEYS.SETTINGS] || {}) };

    if (!skipLiveCheck) {
      const statusRes = await chrome.runtime.sendMessage({ type: MSG.GET_STATUS }).catch(() => null);
      if (statusRes && statusRes.ok) {
        state.liveStatus = statusRes;
      } else {
        state.liveStatus = {
          ok: false,
          loggedIn: false,
          viewer: null,
          job: storage[STORAGE_KEYS.JOB_STATE] || null
        };
      }
    } else {
      state.liveStatus = {
        ...state.liveStatus,
        job: jobOverride || storage[STORAGE_KEYS.JOB_STATE] || state.liveStatus.job
      };
    }

    const viewerId = state.liveStatus.viewer?.id;
    if (!state.activeAccountId || !state.accountsData[state.activeAccountId]) {
      state.activeAccountId =
        viewerId ||
        storage[STORAGE_KEYS.ACTIVE_USER_ID] ||
        Object.keys(state.accountsData)[0] ||
        null;
    }

    renderAll();
  }

  async function loadAllData() {
    await syncStorageState(null, false);
  }

  async function startScan() {
    const res = await chrome.runtime.sendMessage({ type: MSG.START_SCAN }).catch((err) => ({
      ok: false,
      error: err?.message || 'Unable to start scan.'
    }));
    if (res && !res.ok && !res.cancelled) {
      showToast(res.error || 'Could not start scan.', true);
    }
    await loadAllData();
  }

  async function toggleWhitelist(ids, shouldAdd) {
    if (!state.activeAccountId || !ids.length) return;
    const current = new Set(getAccountWhitelist().map(String));
    for (const id of ids) {
      if (shouldAdd) {
        current.add(String(id));
        state.selectedIds.delete(String(id));
      } else {
        current.delete(String(id));
      }
    }
    state.whitelistAll[state.activeAccountId] = Array.from(current);
    await chrome.storage.local.set({ [STORAGE_KEYS.WHITELIST]: state.whitelistAll });
    showToast(
      shouldAdd
        ? `Protected ${ids.length} account(s) in whitelist`
        : `Removed ${ids.length} account(s) from whitelist`
    );
    renderAll();
  }

  async function singleUnfollow(user, btn) {
    btn.disabled = true;
    btn.textContent = 'Working…';
    const res = await chrome.runtime
      .sendMessage({ type: MSG.UNFOLLOW_SINGLE, user })
      .catch((err) => ({ ok: false, error: err?.message || 'Unfollow failed.' }));

    if (!res || !res.ok) {
      showToast(res?.error || `Failed to unfollow @${user.username}`, true);
      btn.disabled = false;
      btn.textContent = 'Unfollow';
      return;
    }

    state.selectedIds.delete(user.id);
    showToast(`Unfollowed @${user.username}`);
    await loadAllData();
  }

  async function singleFollow(user, btn) {
    btn.disabled = true;
    btn.textContent = 'Following…';
    const res = await chrome.runtime
      .sendMessage({ type: MSG.FOLLOW_USER, user })
      .catch((err) => ({ ok: false, error: err?.message || 'Follow failed.' }));

    if (!res || !res.ok) {
      showToast(res?.error || `Failed to follow @${user.username}`, true);
      btn.disabled = false;
      btn.textContent = 'Follow Back';
      return;
    }

    showToast(`Followed @${user.username}`);
    await loadAllData();
  }

  function openConfirmModal() {
    const rel = getRelationships();
    if (!rel) return;

    const userMap = new Map();
    for (const u of rel.following) userMap.set(u.id, u);

    const { accepted, skipped } = filterUnfollowTargets(
      Array.from(state.selectedIds),
      getAccountWhitelist(),
      state.settings.skipVerifiedOnSelectAll,
      userMap
    );

    if (!accepted.length) {
      showToast('All selected accounts are protected by whitelist or verified guard.', true);
      return;
    }

    const todayKey = getLocalDateKey();
    const todayUsed = Number(state.dailyStats[todayKey]?.[state.activeAccountId] || 0);
    const remainingCap = Math.max(0, state.settings.dailyLimit - todayUsed);

    if (remainingCap === 0) {
      showToast(`Daily safety cap (${state.settings.dailyLimit}) reached for today.`, true);
      return;
    }

    state.pendingConfirmTargets = accepted;
    const presetInfo = SAFETY_PRESETS[state.settings.preset];
    const etaSec = estimateQueueDurationSeconds(accepted.length, state.settings);

    els.confirmSummary.textContent = `You are about to safely unfollow ${accepted.length} account(s) from @${
      getActiveAccount()?.viewer?.username || 'your account'
    }.`;
    els.confirmCount.textContent = String(accepted.length);
    els.confirmSkipped.textContent = String(skipped.length);
    els.confirmPreset.textContent = presetInfo ? presetInfo.label : 'Custom';
    els.confirmEta.textContent = formatDuration(etaSec);
    els.confirmDailyRemaining.textContent = `${remainingCap} left today`;
    els.confirmModal.classList.remove('hidden');
  }

  function closeConfirmModal() {
    state.pendingConfirmTargets = null;
    els.confirmModal.classList.add('hidden');
  }

  async function startConfirmedQueue() {
    const targets = state.pendingConfirmTargets;
    closeConfirmModal();
    if (!targets || !targets.length) return;

    const res = await chrome.runtime
      .sendMessage({ type: MSG.START_UNFOLLOW_QUEUE, targetIds: targets })
      .catch((err) => ({ ok: false, error: err?.message || 'Unable to start queue.' }));

    if (!res || !res.ok) {
      showToast(res?.error || 'Could not start bulk unfollow.', true);
      return;
    }

    state.selectedIds.clear();
    showToast(`Started safe unfollow queue for ${res.queuedCount} account(s)`);
    await loadAllData();
  }

  function openSettingsModal() {
    const s = state.settings;
    els.setMinDelaySec.value = Math.round(s.minDelayMs / 1000);
    els.setMaxDelaySec.value = Math.round(s.maxDelayMs / 1000);
    els.setBatchSize.value = s.batchSize;
    els.setCooldownSec.value = Math.round(s.batchCooldownMs / 1000);
    els.setDailyLimit.value = s.dailyLimit;
    els.setSkipVerified.checked = Boolean(s.skipVerifiedOnSelectAll);
    els.setFloatingBtn.checked = Boolean(s.showFloatingButton);

    document.querySelectorAll('.preset-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.preset === s.preset);
    });
    els.settingsModal.classList.remove('hidden');
  }

  function applyPresetToInputs(presetId) {
    const p = SAFETY_PRESETS[presetId];
    if (!p) return;
    els.setMinDelaySec.value = Math.round(p.minDelayMs / 1000);
    els.setMaxDelaySec.value = Math.round(p.maxDelayMs / 1000);
    els.setBatchSize.value = p.batchSize;
    els.setCooldownSec.value = Math.round(p.batchCooldownMs / 1000);
    els.setDailyLimit.value = p.dailyLimit;
    document.querySelectorAll('.preset-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.preset === presetId);
    });
  }

  async function saveSettingsFromModal() {
    const minSec = Math.max(2, Number(els.setMinDelaySec.value) || 5);
    const maxSec = Math.max(minSec, Number(els.setMaxDelaySec.value) || 9);
    const activePresetCard = document.querySelector('.preset-card.active');

    const updated = {
      ...state.settings,
      preset: activePresetCard ? activePresetCard.dataset.preset : 'custom',
      minDelayMs: minSec * 1000,
      maxDelayMs: maxSec * 1000,
      batchSize: Math.max(5, Number(els.setBatchSize.value) || 15),
      batchCooldownMs: Math.max(10, Number(els.setCooldownSec.value) || 45) * 1000,
      dailyLimit: Math.max(10, Number(els.setDailyLimit.value) || 75),
      skipVerifiedOnSelectAll: els.setSkipVerified.checked,
      showFloatingButton: els.setFloatingBtn.checked
    };

    state.settings = updated;
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: updated });
    chrome.runtime.sendMessage({ type: MSG.SETTINGS_UPDATED }).catch(() => {});
    els.settingsModal.classList.add('hidden');
    showToast('Settings saved');
    renderAll();
  }

  function exportCurrentCsv() {
    const rel = getRelationships();
    const filtered = getFilteredTabUsers(rel);
    if (!filtered.length) return;
    const csv = buildUsersCsv(filtered, state.activeTab);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const handle = getActiveAccount()?.viewer?.username || 'instagram';
    a.href = url;
    a.download = `ig-orbit-${handle}-${state.activeTab}-${getLocalDateKey()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Exported ${filtered.length} rows to CSV`);
  }

  function selectFilteredBatch(limitCount = Infinity) {
    const rel = getRelationships();
    const filtered = getFilteredTabUsers(rel);
    const whitelistSet = new Set(getAccountWhitelist().map(String));
    if (Number.isFinite(limitCount)) {
      state.selectedIds.clear();
    }
    let added = 0;

    for (const u of filtered) {
      if (added >= limitCount) break;
      if (state.activeTab !== 'whitelisted') {
        if (whitelistSet.has(u.id)) continue;
        if (state.settings.skipVerifiedOnSelectAll && u.isVerified) continue;
      }
      state.selectedIds.add(u.id);
      added += 1;
    }
    renderAll();
  }

  // Event wiring
  els.accountSelect.addEventListener('change', () => {
    state.activeAccountId = els.accountSelect.value;
    state.selectedIds.clear();
    state.renderLimit = PAGE_CHUNK;
    renderAll();
  });

  els.btnScanNow.addEventListener('click', startScan);
  els.btnStopScan.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: MSG.STOP_SCAN }).catch(() => {});
    loadAllData();
  });
  els.btnOpenInstagram.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: MSG.OPEN_INSTAGRAM }).catch(() => {});
  });

  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      const targetTab = el.dataset.tab;
      if (!targetTab) return;
      state.activeTab = targetTab;
      state.selectedIds.clear();
      state.renderLimit = PAGE_CHUNK;
      renderAll();
    });
  });

  els.searchInput.addEventListener('input', () => {
    state.searchQuery = els.searchInput.value;
    state.renderLimit = PAGE_CHUNK;
    renderAll();
  });
  els.chkHideWhitelisted.addEventListener('change', () => {
    state.hideWhitelisted = els.chkHideWhitelisted.checked;
    renderAll();
  });
  els.chkHideVerified.addEventListener('change', () => {
    state.hideVerified = els.chkHideVerified.checked;
    renderAll();
  });
  els.chkHidePrivate.addEventListener('change', () => {
    state.hidePrivate = els.chkHidePrivate.checked;
    renderAll();
  });
  els.sortSelect.addEventListener('change', () => {
    state.sortBy = els.sortSelect.value;
    renderAll();
  });

  els.btnSelectTop25.addEventListener('click', () => selectFilteredBatch(25));
  els.btnSelectTop50.addEventListener('click', () => selectFilteredBatch(50));
  els.btnSelectAll.addEventListener('click', () => selectFilteredBatch(Infinity));
  els.btnClearSelection.addEventListener('click', () => {
    state.selectedIds.clear();
    renderAll();
  });

  els.btnBulkWhitelist.addEventListener('click', () => {
    const ids = Array.from(state.selectedIds);
    toggleWhitelist(ids, state.activeTab !== 'whitelisted');
  });
  els.btnExportCsv.addEventListener('click', exportCurrentCsv);
  els.btnBulkUnfollow.addEventListener('click', openConfirmModal);

  els.btnShowMore.addEventListener('click', () => {
    state.renderLimit += PAGE_CHUNK;
    renderAll();
  });
  els.btnShowAll.addEventListener('click', () => {
    state.renderLimit = Number.MAX_SAFE_INTEGER;
    renderAll();
  });

  els.btnClearLogs.addEventListener('click', async () => {
    if (!state.activeAccountId) {
      state.actionLog = [];
    } else {
      state.actionLog = state.actionLog.filter((l) => l.accountId !== state.activeAccountId);
    }
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTION_LOG]: state.actionLog });
    showToast('Activity log cleared');
    renderAll();
  });

  els.btnQueuePauseResume.addEventListener('click', async () => {
    const job = state.liveStatus.job;
    if (!job) return;
    const type = job.status === JOB_STATUS.PAUSED_QUEUE ? MSG.RESUME_QUEUE : MSG.PAUSE_QUEUE;
    await chrome.runtime.sendMessage({ type }).catch(() => {});
    loadAllData();
  });

  els.btnQueueStop.addEventListener('click', async () => {
    const job = state.liveStatus.job;
    if (!job) return;
    if (job.status === JOB_STATUS.SCANNING) {
      await chrome.runtime.sendMessage({ type: MSG.STOP_SCAN }).catch(() => {});
    } else if (job.status === JOB_STATUS.ERROR_STOPPED) {
      await chrome.runtime.sendMessage({ type: MSG.DISMISS_JOB }).catch(() => {});
    } else {
      await chrome.runtime.sendMessage({ type: MSG.STOP_QUEUE }).catch(() => {});
    }
    loadAllData();
  });

  els.btnCloseConfirm.addEventListener('click', closeConfirmModal);
  els.btnCancelConfirm.addEventListener('click', closeConfirmModal);
  els.btnStartBulkConfirmed.addEventListener('click', startConfirmedQueue);

  els.btnOpenSettings.addEventListener('click', openSettingsModal);
  els.btnCloseSettings.addEventListener('click', () => els.settingsModal.classList.add('hidden'));
  els.btnCancelSettings.addEventListener('click', () => els.settingsModal.classList.add('hidden'));
  els.btnSaveSettings.addEventListener('click', saveSettingsFromModal);

  els.btnOpenAbout.addEventListener('click', () => els.aboutModal.classList.remove('hidden'));
  els.btnCloseAbout.addEventListener('click', () => els.aboutModal.classList.add('hidden'));
  els.btnDoneAbout.addEventListener('click', () => els.aboutModal.classList.add('hidden'));
  els.aboutModal.addEventListener('click', (e) => {
    if (e.target === els.aboutModal) els.aboutModal.classList.add('hidden');
  });

  els.presetGrid.addEventListener('click', (e) => {
    const card = e.target.closest('.preset-card');
    if (card && card.dataset.preset) {
      applyPresetToInputs(card.dataset.preset);
    }
  });

  [els.setMinDelaySec, els.setMaxDelaySec, els.setBatchSize, els.setCooldownSec, els.setDailyLimit].forEach(
    (input) => {
      input.addEventListener('input', () => {
        document.querySelectorAll('.preset-card').forEach((c) => c.classList.remove('active'));
      });
    }
  );

  els.btnClearCache.addEventListener('click', async () => {
    if (!state.activeAccountId) return;
    delete state.accountsData[state.activeAccountId];
    await chrome.storage.local.set({ [STORAGE_KEYS.ACCOUNTS_DATA]: state.accountsData });
    state.selectedIds.clear();
    els.settingsModal.classList.add('hidden');
    showToast('Cached scan data cleared');
    renderAll();
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === MSG.STATE_UPDATED) {
      syncStorageState(msg.job || null, true);
    }
  });

  chrome.storage.onChanged.addListener(() => {
    syncStorageState(null, true);
  });

  // Keep banner countdown smoothly synced every 500ms while a queue is actively waiting
  setInterval(() => {
    if (!document.hidden && isJobBusy(state.liveStatus.job)) {
      renderJobBanner();
    }
  }, 500);

  // Periodic lightweight refresh so Instagram tab connection status stays fresh without interrupting active jobs
  setInterval(() => {
    if (!document.hidden && !isJobBusy(state.liveStatus.job)) {
      chrome.runtime.sendMessage({ type: MSG.GET_STATUS }).then((res) => {
        if (res && res.ok) {
          state.liveStatus = res;
          renderHeaderAndKpis(getRelationships());
          renderJobBanner();
        }
      }).catch(() => {});
    }
  }, 5000);

  loadAllData();
})();
