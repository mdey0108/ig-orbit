importScripts('../shared/constants.js', '../shared/logic.js');

const {
  STORAGE_KEYS,
  DEFAULT_SETTINGS,
  MSG,
  JOB_STATUS
} = globalThis.IGMConstants;

const {
  computeRelationshipSets,
  filterUnfollowTargets,
  classifyInstagramError,
  computeJitterDelayMs,
  shouldTakeBatchCooldown,
  getLocalDateKey
} = globalThis.IGMLogic;

const INSTAGRAM_URL_PATTERNS = [
  'https://www.instagram.com/*',
  'https://instagram.com/*'
];

const QUEUE_ALARM_NAME = 'igm_queue_keepalive';

const queueState = {
  active: false,
  stopFlag: false,
  pauseFlag: false,
  job: createIdleJob()
};

function createIdleJob() {
  return {
    status: JOB_STATUS.IDLE,
    type: null,
    accountId: null,
    startedAt: null,
    message: '',
    progress: {
      phase: '',
      followingFetched: 0,
      followingTotal: null,
      followersFetched: 0,
      followersTotal: null,
      queueTotal: 0,
      queueCompleted: 0,
      queueFailed: 0,
      queueSkipped: 0,
      currentTargetUsername: '',
      nextActionInSec: 0,
      nextActionAt: 0,
      cooldownRemainingSec: 0,
      cooldownUntil: 0,
      lastError: null
    }
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getInstagramCookieAuth() {
  try {
    const [dsCookie, sessionCookie, csrfCookie] = await Promise.all([
      chrome.cookies.get({ url: 'https://www.instagram.com/', name: 'ds_user_id' }),
      chrome.cookies.get({ url: 'https://www.instagram.com/', name: 'sessionid' }),
      chrome.cookies.get({ url: 'https://www.instagram.com/', name: 'csrftoken' })
    ]);
    return {
      dsUserId: dsCookie?.value || '',
      hasSessionCookie: Boolean(sessionCookie?.value),
      csrftoken: csrfCookie?.value || ''
    };
  } catch (_) {
    return { dsUserId: '', hasSessionCookie: false, csrftoken: '' };
  }
}

async function findBestInstagramTab() {
  const tabs = await chrome.tabs.query({ url: INSTAGRAM_URL_PATTERNS });
  if (!tabs.length) return null;

  const isAuthScreen = (url = '') =>
    url.includes('/accounts/login') || url.includes('/accounts/emailsignup') || url.includes('/challenge');

  const activeNonLogin = tabs.find((t) => t.active && !isAuthScreen(t.url));
  if (activeNonLogin) return activeNonLogin;

  const anyNonLogin = tabs.find((t) => !isAuthScreen(t.url));
  if (anyNonLogin) return anyNonLogin;

  const active = tabs.find((t) => t.active);
  return active || tabs[0];
}

async function ensureContentInjected(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: MSG.PING_CONTENT });
    if (ping && ping.ok) return true;
  } catch (_) {
    // Not yet injected into this already-open tab; inject both MAIN and ISOLATED scripts.
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['src/content/instagram-page-bridge.js'],
    world: 'MAIN'
  });

  await chrome.scripting.executeScript({
    target: { tabId },
    files: [
      'src/shared/constants.js',
      'src/shared/logic.js',
      'src/content/content.js'
    ],
    world: 'ISOLATED'
  });

  return true;
}

async function sendToInstagramTab(message) {
  const tab = await findBestInstagramTab();
  if (!tab || !tab.id) {
    return {
      ok: false,
      noInstagramTab: true,
      error: 'No instagram.com tab is open. Open Instagram and sign in first.'
    };
  }

  try {
    await ensureContentInjected(tab.id);
    const cookieAuth = await getInstagramCookieAuth();
    const response = await chrome.tabs.sendMessage(tab.id, {
      ...message,
      cookieAuth
    });
    return response || { ok: false, error: 'Empty response from Instagram tab.' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Instagram tab. Try refreshing instagram.com.'
    };
  }
}

async function persistQueueJob() {
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.JOB_STATE]: queueState.job });
    chrome.runtime.sendMessage({
      type: MSG.STATE_UPDATED,
      job: queueState.job
    }).catch(() => {});
  } catch (_) {
    // Ignore broadcast errors when no UI listener is active
  }
  await refreshActionBadge();
}

async function appendActionLog(entry) {
  const res = await chrome.storage.local.get([STORAGE_KEYS.ACTION_LOG]);
  const logs = Array.isArray(res[STORAGE_KEYS.ACTION_LOG]) ? res[STORAGE_KEYS.ACTION_LOG] : [];
  logs.unshift(entry);
  if (logs.length > 1000) {
    logs.length = 1000;
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.ACTION_LOG]: logs });
}

async function getTodayUnfollowCount(accountId) {
  const res = await chrome.storage.local.get([STORAGE_KEYS.DAILY_STATS]);
  const stats = res[STORAGE_KEYS.DAILY_STATS] || {};
  const dateKey = getLocalDateKey();
  return Number(stats[dateKey]?.[accountId] || 0);
}

async function incrementTodayUnfollowCount(accountId) {
  const res = await chrome.storage.local.get([STORAGE_KEYS.DAILY_STATS]);
  const stats = res[STORAGE_KEYS.DAILY_STATS] || {};
  const dateKey = getLocalDateKey();
  const cleaned = { [dateKey]: { ...(stats[dateKey] || {}) } };
  cleaned[dateKey][accountId] = Number(cleaned[dateKey][accountId] || 0) + 1;
  await chrome.storage.local.set({ [STORAGE_KEYS.DAILY_STATS]: cleaned });
  return cleaned[dateKey][accountId];
}

async function removeFollowingFromAccountCache(accountId, targetUserId) {
  const res = await chrome.storage.local.get([STORAGE_KEYS.ACCOUNTS_DATA]);
  const accountsData = res[STORAGE_KEYS.ACCOUNTS_DATA] || {};
  const account = accountsData[accountId];
  if (!account || !Array.isArray(account.following)) return;
  account.following = account.following.filter((u) => String(u.id) !== String(targetUserId));
  if (account.viewer && typeof account.viewer.followingCount === 'number') {
    account.viewer.followingCount = Math.max(0, account.viewer.followingCount - 1);
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.ACCOUNTS_DATA]: accountsData });
}

async function waitWhileQueuePaused() {
  while (queueState.pauseFlag && !queueState.stopFlag) {
    await sleep(300);
  }
}

async function waitWallClockCountdown(totalMs, onTickSec) {
  const deadline = Date.now() + Math.max(0, totalMs);
  if (totalMs > 20000 && chrome.alarms) {
    try {
      await chrome.alarms.create(QUEUE_ALARM_NAME, { when: deadline });
    } catch (_) {
      // Alarm API optional if unavailable
    }
  }

  let lastReportedSec = -1;
  while (true) {
    if (queueState.stopFlag || queueState.pauseFlag) {
      await chrome.alarms.clear(QUEUE_ALARM_NAME).catch(() => {});
      return false;
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;

    const sec = Math.ceil(remainingMs / 1000);
    if (sec !== lastReportedSec) {
      lastReportedSec = sec;
      await onTickSec(sec, deadline);
    }
    await sleep(Math.min(900, Math.max(60, remainingMs)));
  }

  await chrome.alarms.clear(QUEUE_ALARM_NAME).catch(() => {});
  await onTickSec(0, 0);
  return !(queueState.stopFlag || queueState.pauseFlag);
}

async function executeQueueLoop(accountId, acceptedIds, userMap, settings) {
  let successInRun = 0;
  let consecutiveFailures = 0;

  try {
    for (let i = 0; i < acceptedIds.length; i += 1) {
      if (queueState.stopFlag) break;

      if (queueState.pauseFlag) {
        queueState.job.status = JOB_STATUS.PAUSED_QUEUE;
        queueState.job.progress.nextActionInSec = 0;
        queueState.job.progress.nextActionAt = 0;
        queueState.job.progress.cooldownRemainingSec = 0;
        queueState.job.progress.cooldownUntil = 0;
        queueState.job.message = 'Batch unfollow paused.';
        await persistQueueJob();
        await waitWhileQueuePaused();
        if (queueState.stopFlag) break;
        queueState.job.status = JOB_STATUS.RUNNING_QUEUE;
      }

      const todayCount = await getTodayUnfollowCount(accountId);
      if (todayCount >= settings.dailyLimit) {
        queueState.job.status = JOB_STATUS.ERROR_STOPPED;
        queueState.job.message = `Paused at daily safety cap (${todayCount}/${settings.dailyLimit} unfollows today).`;
        await persistQueueJob();
        return;
      }

      const targetId = acceptedIds[i];
      const userObj = userMap.get(targetId) || { id: targetId, username: targetId, fullName: '' };
      queueState.job.progress.currentTargetUsername = userObj.username;
      queueState.job.progress.nextActionInSec = 0;
      queueState.job.progress.nextActionAt = 0;
      queueState.job.progress.cooldownRemainingSec = 0;
      queueState.job.progress.cooldownUntil = 0;
      queueState.job.message = `Unfollowing @${userObj.username} (${i + 1}/${acceptedIds.length})...`;
      await persistQueueJob();

      const res = await sendToInstagramTab({
        type: MSG.EXEC_UNFOLLOW_STEP,
        userId: targetId
      });

      if (res && res.ok) {
        consecutiveFailures = 0;
        successInRun += 1;
        queueState.job.progress.queueCompleted += 1;
        await removeFollowingFromAccountCache(accountId, targetId);
        await incrementTodayUnfollowCount(accountId);
        await appendActionLog({
          id: targetId,
          accountId,
          username: userObj.username,
          fullName: userObj.fullName || '',
          action: 'unfollow',
          status: 'success',
          timestamp: Date.now()
        });
      } else {
        consecutiveFailures += 1;
        const classified = res?.noInstagramTab
          ? {
              code: 'NO_INSTAGRAM_TAB',
              fatal: true,
              message: res.error || 'Instagram tab was closed.'
            }
          : classifyInstagramError(res?.status, res?.data, res?.rawText || res?.error);
        queueState.job.progress.queueFailed += 1;
        await appendActionLog({
          id: targetId,
          accountId,
          username: userObj.username,
          fullName: userObj.fullName || '',
          action: 'unfollow',
          status: 'failed',
          errorCode: classified.code,
          errorMessage: classified.message,
          timestamp: Date.now()
        });

        if (classified.fatal || consecutiveFailures >= 2) {
          queueState.job.status = JOB_STATUS.ERROR_STOPPED;
          queueState.job.progress.lastError = classified;
          queueState.job.message = `Stopped safely: ${classified.message}`;
          await persistQueueJob();
          return;
        }
      }

      const remaining = acceptedIds.length - (i + 1);
      if (remaining <= 0 || queueState.stopFlag) break;

      if (shouldTakeBatchCooldown(successInRun, settings.batchSize, remaining)) {
        queueState.job.status = JOB_STATUS.COOLDOWN;
        queueState.job.message = `Taking a safety cooldown break (${Math.round(settings.batchCooldownMs / 1000)}s) to protect your account...`;
        await persistQueueJob();

        await waitWallClockCountdown(settings.batchCooldownMs, async (sec, deadline) => {
          queueState.job.progress.cooldownRemainingSec = sec;
          queueState.job.progress.cooldownUntil = deadline;
          await persistQueueJob();
        });

        if (queueState.pauseFlag && !queueState.stopFlag) {
          queueState.job.status = JOB_STATUS.PAUSED_QUEUE;
          queueState.job.progress.cooldownRemainingSec = 0;
          queueState.job.progress.cooldownUntil = 0;
          queueState.job.message = 'Batch unfollow paused.';
          await persistQueueJob();
          await waitWhileQueuePaused();
        }
        if (queueState.stopFlag) break;
        queueState.job.status = JOB_STATUS.RUNNING_QUEUE;
      } else {
        const delayMs = computeJitterDelayMs(settings.minDelayMs, settings.maxDelayMs);
        await waitWallClockCountdown(delayMs, async (sec, deadline) => {
          queueState.job.progress.nextActionInSec = sec;
          queueState.job.progress.nextActionAt = deadline;
          await persistQueueJob();
        });

        if (queueState.pauseFlag && !queueState.stopFlag) {
          queueState.job.status = JOB_STATUS.PAUSED_QUEUE;
          queueState.job.progress.nextActionInSec = 0;
          queueState.job.progress.nextActionAt = 0;
          queueState.job.message = 'Batch unfollow paused.';
          await persistQueueJob();
          await waitWhileQueuePaused();
          if (!queueState.stopFlag) {
            queueState.job.status = JOB_STATUS.RUNNING_QUEUE;
          }
        }
      }
    }

    if (queueState.stopFlag) {
      queueState.job.status = JOB_STATUS.IDLE;
      queueState.job.message = `Stopped cleanly. Unfollowed ${queueState.job.progress.queueCompleted} account(s).`;
    } else {
      queueState.job.status = JOB_STATUS.COMPLETED;
      queueState.job.message = `Finished! Unfollowed ${queueState.job.progress.queueCompleted} account(s)${
        queueState.job.progress.queueFailed ? ` (${queueState.job.progress.queueFailed} failed)` : ''
      }.`;
    }
    queueState.job.progress.currentTargetUsername = '';
    queueState.job.progress.nextActionInSec = 0;
    queueState.job.progress.nextActionAt = 0;
    queueState.job.progress.cooldownRemainingSec = 0;
    queueState.job.progress.cooldownUntil = 0;
    await persistQueueJob();
  } catch (err) {
    queueState.job.status = JOB_STATUS.ERROR_STOPPED;
    queueState.job.progress.nextActionInSec = 0;
    queueState.job.progress.nextActionAt = 0;
    queueState.job.progress.cooldownRemainingSec = 0;
    queueState.job.progress.cooldownUntil = 0;
    queueState.job.message = `Stopped safely: ${err instanceof Error ? err.message : String(err)}`;
    await persistQueueJob();
  } finally {
    queueState.active = false;
    await chrome.alarms.clear(QUEUE_ALARM_NAME).catch(() => {});
  }
}

async function startUnfollowQueue(rawTargetIds) {
  if (queueState.active) {
    return { ok: false, error: 'A bulk unfollow queue is already running.' };
  }

  const storedState = await chrome.storage.local.get([
    STORAGE_KEYS.JOB_STATE,
    STORAGE_KEYS.ACCOUNTS_DATA,
    STORAGE_KEYS.WHITELIST,
    STORAGE_KEYS.SETTINGS
  ]);

  if (storedState[STORAGE_KEYS.JOB_STATE]?.status === JOB_STATUS.SCANNING) {
    return { ok: false, error: 'A follower scan is currently running.' };
  }

  const statusRes = await sendToInstagramTab({ type: MSG.GET_STATUS });
  if (!statusRes.ok || !statusRes.loggedIn || !statusRes.viewer) {
    return {
      ok: false,
      error: statusRes.error || 'Please keep an authenticated instagram.com tab open to unfollow.'
    };
  }

  const viewer = statusRes.viewer;
  const accountId = viewer.id;
  const settings = { ...DEFAULT_SETTINGS, ...(storedState[STORAGE_KEYS.SETTINGS] || {}) };
  const accountData = storedState[STORAGE_KEYS.ACCOUNTS_DATA]?.[accountId];
  const whitelistAll = storedState[STORAGE_KEYS.WHITELIST] || {};
  const accountWhitelist = Array.isArray(whitelistAll[accountId]) ? whitelistAll[accountId] : [];

  const userMap = new Map();
  for (const u of accountData?.following || []) {
    userMap.set(String(u.id), u);
  }

  const { accepted, skipped } = filterUnfollowTargets(
    rawTargetIds,
    accountWhitelist,
    settings.skipVerifiedOnSelectAll,
    userMap
  );

  if (!accepted.length) {
    return {
      ok: false,
      error: skipped.length
        ? 'All selected accounts are protected by your whitelist or verified guard.'
        : 'No valid accounts selected to unfollow.'
    };
  }

  const todayCount = await getTodayUnfollowCount(accountId);
  if (todayCount >= settings.dailyLimit) {
    return {
      ok: false,
      error: `Daily safety cap reached (${todayCount}/${settings.dailyLimit} unfollows today). You can adjust this limit in Settings.`
    };
  }

  queueState.active = true;
  queueState.stopFlag = false;
  queueState.pauseFlag = false;
  queueState.job = createIdleJob();
  queueState.job.status = JOB_STATUS.RUNNING_QUEUE;
  queueState.job.type = 'unfollow_queue';
  queueState.job.accountId = accountId;
  queueState.job.startedAt = Date.now();
  queueState.job.progress.queueTotal = accepted.length;
  queueState.job.progress.queueSkipped = skipped.length;
  queueState.job.message = `Starting safe batch unfollow (${accepted.length} accounts)...`;
  await persistQueueJob();

  executeQueueLoop(accountId, accepted, userMap, settings);
  return {
    ok: true,
    queuedCount: accepted.length,
    skippedCount: skipped.length
  };
}

async function openOrFocusDashboard() {
  const dashboardUrl = chrome.runtime.getURL('src/dashboard/dashboard.html');
  const existing = await chrome.tabs.query({ url: dashboardUrl });
  if (existing.length && existing[0].id) {
    const tab = existing[0];
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return { ok: true, tabId: tab.id };
  }

  const created = await chrome.tabs.create({ url: dashboardUrl, active: true });
  return { ok: true, tabId: created.id };
}

async function openOrFocusInstagram() {
  const existing = await findBestInstagramTab();
  if (existing && existing.id) {
    await chrome.tabs.update(existing.id, { active: true });
    if (existing.windowId !== undefined) {
      await chrome.windows.update(existing.windowId, { focused: true });
    }
    return { ok: true, tabId: existing.id };
  }
  const created = await chrome.tabs.create({ url: 'https://www.instagram.com/', active: true });
  return { ok: true, tabId: created.id };
}

async function refreshActionBadge() {
  try {
    const data = await chrome.storage.local.get([
      STORAGE_KEYS.JOB_STATE,
      STORAGE_KEYS.ACTIVE_USER_ID,
      STORAGE_KEYS.ACCOUNTS_DATA,
      STORAGE_KEYS.WHITELIST
    ]);

    const job = queueState.active ? queueState.job : data[STORAGE_KEYS.JOB_STATE];
    if (job && (job.status === JOB_STATUS.RUNNING_QUEUE || job.status === JOB_STATUS.COOLDOWN)) {
      const done = job.progress?.queueCompleted || 0;
      const total = job.progress?.queueTotal || 0;
      await chrome.action.setBadgeText({ text: `${done}/${total}` });
      await chrome.action.setBadgeBackgroundColor({ color: '#ec4899' });
      return;
    }

    if (job && job.status === JOB_STATUS.SCANNING) {
      await chrome.action.setBadgeText({ text: '...' });
      await chrome.action.setBadgeBackgroundColor({ color: '#8b5cf6' });
      return;
    }

    const activeId = data[STORAGE_KEYS.ACTIVE_USER_ID];
    const account = activeId ? data[STORAGE_KEYS.ACCOUNTS_DATA]?.[activeId] : null;
    if (account && Array.isArray(account.following) && Array.isArray(account.followers)) {
      const whitelist = data[STORAGE_KEYS.WHITELIST]?.[activeId] || [];
      const rel = computeRelationshipSets(account.followers, account.following, whitelist);
      const count = rel.stats.notFollowingBackCount;
      await chrome.action.setBadgeText({ text: count > 999 ? '999+' : String(count) });
      await chrome.action.setBadgeBackgroundColor({ color: count > 0 ? '#e11d48' : '#10b981' });
      return;
    }

    await chrome.action.setBadgeText({ text: '' });
  } catch (_) {
    // Badge updates are non-critical
  }
}

const CONTENT_FORWARDED_TYPES = new Set([
  MSG.START_SCAN,
  MSG.STOP_SCAN,
  MSG.FOLLOW_USER,
  MSG.UNFOLLOW_SINGLE,
  MSG.SETTINGS_UPDATED
]);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === MSG.OPEN_DASHBOARD) {
    openOrFocusDashboard().then(sendResponse);
    return true;
  }

  if (message.type === MSG.OPEN_INSTAGRAM) {
    openOrFocusInstagram().then(sendResponse);
    return true;
  }

  if (message.type === MSG.GET_STATUS) {
    sendToInstagramTab(message).then(async (res) => {
      const stored = await chrome.storage.local.get([STORAGE_KEYS.JOB_STATE]);
      const storedJob = stored[STORAGE_KEYS.JOB_STATE];
      let effectiveJob = res?.job || createIdleJob();
      if (queueState.active) {
        effectiveJob = queueState.job;
      } else if (
        storedJob &&
        (storedJob.status === JOB_STATUS.ERROR_STOPPED || storedJob.status === JOB_STATUS.COMPLETED) &&
        (!effectiveJob || effectiveJob.status === JOB_STATUS.IDLE)
      ) {
        effectiveJob = storedJob;
      }
      sendResponse({
        ...(res || { ok: false, loggedIn: false, viewer: null }),
        job: effectiveJob
      });
    });
    return true;
  }

  if (message.type === MSG.START_UNFOLLOW_QUEUE) {
    startUnfollowQueue(message.targetIds || []).then(sendResponse);
    return true;
  }

  if (message.type === MSG.PAUSE_QUEUE) {
    queueState.pauseFlag = true;
    if (queueState.active) {
      queueState.job.status = JOB_STATUS.PAUSED_QUEUE;
      queueState.job.message = 'Pausing queue...';
      persistQueueJob().then(() => sendResponse({ ok: true }));
    } else {
      sendResponse({ ok: true });
    }
    return true;
  }

  if (message.type === MSG.RESUME_QUEUE) {
    queueState.pauseFlag = false;
    if (queueState.active) {
      queueState.job.status = JOB_STATUS.RUNNING_QUEUE;
      queueState.job.message = 'Resuming batch unfollow...';
      persistQueueJob().then(() => sendResponse({ ok: true }));
    } else {
      sendResponse({ ok: true });
    }
    return true;
  }

  if (message.type === MSG.STOP_QUEUE) {
    queueState.stopFlag = true;
    queueState.pauseFlag = false;
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === MSG.DISMISS_JOB) {
    if (!queueState.active) {
      queueState.job = createIdleJob();
      persistQueueJob().then(() => {
        sendToInstagramTab({ type: MSG.DISMISS_JOB }).catch(() => {});
        sendResponse({ ok: true });
      });
      return true;
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === MSG.STATE_UPDATED) {
    refreshActionBadge();
    return false;
  }

  if (CONTENT_FORWARDED_TYPES.has(message.type)) {
    sendToInstagramTab(message).then((res) => {
      refreshActionBadge();
      sendResponse(res);
    });
    return true;
  }

  return false;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === QUEUE_ALARM_NAME) {
    refreshActionBadge();
  }
});

chrome.storage.onChanged.addListener(() => {
  refreshActionBadge();
});

chrome.runtime.onInstalled.addListener(() => {
  refreshActionBadge();
});

// Clear stale in-memory job states from a prior terminated Service Worker lifecycle
chrome.storage.local.get([STORAGE_KEYS.JOB_STATE]).then((res) => {
  const prev = res[STORAGE_KEYS.JOB_STATE];
  if (
    !queueState.active &&
    prev &&
    (prev.status === JOB_STATUS.RUNNING_QUEUE ||
      prev.status === JOB_STATUS.COOLDOWN ||
      prev.status === JOB_STATUS.PAUSED_QUEUE)
  ) {
    chrome.storage.local.set({ [STORAGE_KEYS.JOB_STATE]: createIdleJob() }).catch(() => {});
  }
}).catch(() => {});

refreshActionBadge();
