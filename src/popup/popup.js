(function () {
  'use strict';

  const { STORAGE_KEYS, DEFAULT_SETTINGS, MSG, JOB_STATUS } = globalThis.IGMConstants;
  const { computeRelationshipSets, getMonogramInfo, getLocalDateKey } = globalThis.IGMLogic;

  const els = {
    connectionPill: document.getElementById('connectionPill'),
    accountCard: document.getElementById('accountCard'),
    avatarSlot: document.getElementById('avatarSlot'),
    accountUsername: document.getElementById('accountUsername'),
    accountSub: document.getElementById('accountSub'),
    noticeBanner: document.getElementById('noticeBanner'),
    statFollowing: document.getElementById('statFollowing'),
    statFollowers: document.getElementById('statFollowers'),
    statNotBack: document.getElementById('statNotBack'),
    jobCard: document.getElementById('jobCard'),
    jobTitle: document.getElementById('jobTitle'),
    jobCounter: document.getElementById('jobCounter'),
    jobProgressBar: document.getElementById('jobProgressBar'),
    jobMessage: document.getElementById('jobMessage'),
    btnPauseResume: document.getElementById('btnPauseResume'),
    btnStopJob: document.getElementById('btnStopJob'),
    btnOpenDashboard: document.getElementById('btnOpenDashboard'),
    btnScan: document.getElementById('btnScan'),
    btnOpenIg: document.getElementById('btnOpenIg'),
    dailySafetyText: document.getElementById('dailySafetyText')
  };

  let currentJob = null;
  let liveConnected = false;
  let liveLoggedIn = false;
  let cachedLiveViewer = null;

  function renderAvatar(container, user) {
    container.textContent = '';
    const mono = getMonogramInfo(user?.username);
    container.style.background = `linear-gradient(135deg, hsl(${mono.hue}, 70%, 48%), hsl(${(mono.hue + 40) % 360}, 75%, 38%))`;

    if (user?.profilePicUrl) {
      const img = document.createElement('img');
      img.src = user.profilePicUrl;
      img.alt = user.username || '';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => {
        container.textContent = mono.initials;
      });
      container.appendChild(img);
    } else {
      container.textContent = mono.initials;
    }
  }

  function formatRelativeTime(ts) {
    if (!ts) return 'Not scanned yet';
    const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'Scanned just now';
    if (diffSec < 3600) return `Scanned ${Math.round(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `Scanned ${Math.round(diffSec / 3600)}h ago`;
    return `Scanned ${Math.round(diffSec / 86400)}d ago`;
  }

  function showNotice(text, isError = false) {
    if (!text) {
      els.noticeBanner.classList.add('hidden');
      els.noticeBanner.textContent = '';
      return;
    }
    els.noticeBanner.textContent = text;
    els.noticeBanner.classList.remove('hidden');
    els.noticeBanner.classList.toggle('notice-error', isError);
  }

  function renderJob(job) {
    currentJob = job;
    const activeStatuses = new Set([
      JOB_STATUS.SCANNING,
      JOB_STATUS.RUNNING_QUEUE,
      JOB_STATUS.PAUSED_QUEUE,
      JOB_STATUS.COOLDOWN,
      JOB_STATUS.ERROR_STOPPED
    ]);

    if (!job || !activeStatuses.has(job.status)) {
      els.jobCard.classList.add('hidden');
      els.btnScan.disabled = !liveLoggedIn;
      return;
    }

    els.jobCard.classList.remove('hidden');
    els.jobMessage.textContent = job.message || '';

    if (job.status === JOB_STATUS.SCANNING) {
      els.jobTitle.textContent = 'Scanning Instagram…';
      const p = job.progress || {};
      const fetched = (p.followingFetched || 0) + (p.followersFetched || 0);
      const total = (p.followingTotal || 0) + (p.followersTotal || 0);
      const pct = total > 0 ? Math.min(100, Math.round((fetched / total) * 100)) : 25;
      els.jobProgressBar.style.width = `${pct}%`;
      els.jobCounter.textContent = total > 0 ? `${fetched} / ${total}` : `${fetched} loaded`;
      els.btnPauseResume.classList.add('hidden');
      els.btnStopJob.textContent = 'Stop Scan';
      els.btnScan.disabled = true;
    } else if (job.status === JOB_STATUS.ERROR_STOPPED) {
      els.jobTitle.textContent = 'Stopped for Safety';
      els.jobProgressBar.style.width = '100%';
      els.jobCounter.textContent = '';
      els.btnPauseResume.classList.add('hidden');
      els.btnStopJob.textContent = 'Dismiss';
      els.btnScan.disabled = !liveLoggedIn;
    } else {
      const p = job.progress || {};
      const total = Math.max(1, p.queueTotal || 1);
      const done = p.queueCompleted || 0;
      const pct = Math.min(100, Math.round((done / total) * 100));
      els.jobProgressBar.style.width = `${pct}%`;
      els.jobCounter.textContent = `${done} / ${total}`;

      if (job.status === JOB_STATUS.PAUSED_QUEUE) {
        els.jobTitle.textContent = 'Batch Unfollow Paused';
        els.btnPauseResume.textContent = 'Resume';
      } else if (job.status === JOB_STATUS.COOLDOWN) {
        els.jobTitle.textContent = `Cooldown (${p.cooldownRemainingSec || 0}s)`;
        els.btnPauseResume.textContent = 'Pause';
      } else {
        els.jobTitle.textContent = p.nextActionInSec
          ? `Next unfollow in ${p.nextActionInSec}s`
          : 'Unfollowing Safely…';
        els.btnPauseResume.textContent = 'Pause';
      }
      els.btnPauseResume.classList.remove('hidden');
      els.btnStopJob.textContent = 'Stop';
      els.btnScan.disabled = true;
    }
  }

  async function syncState(skipLiveCheck = false, jobOverride = null) {
    const storage = await chrome.storage.local.get([
      STORAGE_KEYS.ACCOUNTS_DATA,
      STORAGE_KEYS.ACTIVE_USER_ID,
      STORAGE_KEYS.WHITELIST,
      STORAGE_KEYS.SETTINGS,
      STORAGE_KEYS.DAILY_STATS,
      STORAGE_KEYS.JOB_STATE
    ]);

    const settings = { ...DEFAULT_SETTINGS, ...(storage[STORAGE_KEYS.SETTINGS] || {}) };
    if (!skipLiveCheck) {
      const statusRes = await chrome.runtime.sendMessage({ type: MSG.GET_STATUS }).catch(() => null);
      if (statusRes && statusRes.ok) {
        liveConnected = true;
        liveLoggedIn = Boolean(statusRes.loggedIn);
        cachedLiveViewer = statusRes.viewer || null;
        if (liveLoggedIn && cachedLiveViewer) {
          els.connectionPill.textContent = 'Connected';
          els.connectionPill.className = 'pill pill-ok';
          showNotice('');
        } else {
          els.connectionPill.textContent = 'Sign in needed';
          els.connectionPill.className = 'pill pill-warn';
          showNotice('Please log in to your account on instagram.com, then click Scan Followers.');
        }
        renderJob(statusRes.job);
      } else {
        liveConnected = false;
        liveLoggedIn = false;
        cachedLiveViewer = null;
        els.connectionPill.textContent = 'IG tab closed';
        els.connectionPill.className = 'pill pill-muted';
        showNotice('Open instagram.com in a tab to scan or unfollow. You can still browse your last scan in the Dashboard.');
        renderJob(storage[STORAGE_KEYS.JOB_STATE]);
      }
    } else {
      renderJob(jobOverride || storage[STORAGE_KEYS.JOB_STATE] || currentJob);
    }

    const activeViewer = cachedLiveViewer;

    const activeId = activeViewer?.id || storage[STORAGE_KEYS.ACTIVE_USER_ID];
    const accountsData = storage[STORAGE_KEYS.ACCOUNTS_DATA] || {};
    const account = activeId ? accountsData[activeId] : null;
    const displayViewer = activeViewer || account?.viewer || null;

    if (displayViewer) {
      els.accountCard.classList.remove('hidden');
      renderAvatar(els.avatarSlot, displayViewer);
      els.accountUsername.textContent = `@${displayViewer.username}`;
      els.accountSub.textContent = account?.scannedAt
        ? formatRelativeTime(account.scannedAt)
        : 'Ready for first scan';
    } else {
      els.accountCard.classList.add('hidden');
    }

    if (account && Array.isArray(account.following) && Array.isArray(account.followers)) {
      const whitelist = storage[STORAGE_KEYS.WHITELIST]?.[activeId] || [];
      const rel = computeRelationshipSets(account.followers, account.following, whitelist);
      els.statFollowing.textContent = String(rel.stats.followingCount);
      els.statFollowers.textContent = String(rel.stats.followersCount);
      els.statNotBack.textContent = String(rel.stats.notFollowingBackCount);
    } else if (displayViewer) {
      els.statFollowing.textContent = displayViewer.followingCount ?? '—';
      els.statFollowers.textContent = displayViewer.followerCount ?? '—';
      els.statNotBack.textContent = '—';
    } else {
      els.statFollowing.textContent = '—';
      els.statFollowers.textContent = '—';
      els.statNotBack.textContent = '—';
    }

    const todayKey = getLocalDateKey();
    const todayUsed = activeId ? Number(storage[STORAGE_KEYS.DAILY_STATS]?.[todayKey]?.[activeId] || 0) : 0;
    els.dailySafetyText.textContent = `Daily safety: ${todayUsed} / ${settings.dailyLimit}`;
    els.btnScan.disabled = !liveConnected || !liveLoggedIn || (currentJob && currentJob.status === JOB_STATUS.SCANNING);
  }

  els.btnOpenDashboard.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: MSG.OPEN_DASHBOARD }).catch(() => {});
  });

  els.btnOpenIg.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: MSG.OPEN_INSTAGRAM }).catch(() => {});
  });

  els.btnScan.addEventListener('click', async () => {
    showNotice('');
    const res = await chrome.runtime.sendMessage({ type: MSG.START_SCAN }).catch((err) => ({
      ok: false,
      error: err?.message || 'Failed to start scan.'
    }));
    if (res && !res.ok && !res.cancelled) {
      showNotice(res.error || 'Could not start scan.', true);
    }
    refreshState();
  });

  els.btnPauseResume.addEventListener('click', async () => {
    if (!currentJob) return;
    const type =
      currentJob.status === JOB_STATUS.PAUSED_QUEUE ? MSG.RESUME_QUEUE : MSG.PAUSE_QUEUE;
    await chrome.runtime.sendMessage({ type }).catch(() => {});
    refreshState();
  });

  els.btnStopJob.addEventListener('click', async () => {
    if (!currentJob) return;
    if (currentJob.status === JOB_STATUS.SCANNING) {
      await chrome.runtime.sendMessage({ type: MSG.STOP_SCAN }).catch(() => {});
    } else if (currentJob.status === JOB_STATUS.ERROR_STOPPED) {
      await chrome.runtime.sendMessage({ type: MSG.DISMISS_JOB }).catch(() => {});
    } else {
      await chrome.runtime.sendMessage({ type: MSG.STOP_QUEUE }).catch(() => {});
    }
    refreshState();
  });

  async function refreshState() {
    await syncState(false, null);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === MSG.STATE_UPDATED) {
      syncState(true, msg.job || null);
    }
  });

  chrome.storage.onChanged.addListener(() => {
    syncState(true, null);
  });

  refreshState();
})();
