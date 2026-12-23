(function () {
  'use strict';

  if (globalThis.__IGM_CONTENT_LOADED__) return;
  globalThis.__IGM_CONTENT_LOADED__ = true;

  const {
    STORAGE_KEYS,
    DEFAULT_SETTINGS,
    MSG,
    JOB_STATUS
  } = globalThis.IGMConstants;

  const {
    normalizeUser,
    dedupeUsers,
    filterUnfollowTargets,
    classifyInstagramError,
    computeJitterDelayMs,
    shouldTakeBatchCooldown,
    getLocalDateKey
  } = globalThis.IGMLogic;

  const REQ_SOURCE = 'IGM_BRIDGE_REQ';
  const RES_SOURCE = 'IGM_BRIDGE_RES';
  const pendingBridgeRequests = new Map();
  let bridgeCounter = 0;

  const runtime = {
    job: createIdleJob(),
    scanCancelFlag: false,
    queueStopFlag: false,
    queuePauseFlag: false,
    activeAccountId: null,
    cachedViewer: null,
    viewerCachedAt: 0,
    lastCookieAuth: null
  };

  async function resolveViewer(cookieAuth, forceRefresh = false) {
    if (cookieAuth) {
      runtime.lastCookieAuth = cookieAuth;
    }
    const cacheValid =
      !forceRefresh &&
      runtime.cachedViewer &&
      Date.now() - runtime.viewerCachedAt < 60000;
    if (cacheValid) {
      return { ok: true, status: 200, viewer: runtime.cachedViewer };
    }
    const viewerRes = await callBridge('GET_VIEWER', {
      cookieAuth: runtime.lastCookieAuth
    }).catch(() => ({ ok: false, status: 0, rawText: 'Bridge call failed' }));
    if (viewerRes.ok && viewerRes.viewer) {
      runtime.cachedViewer = viewerRes.viewer;
      runtime.viewerCachedAt = Date.now();
      runtime.activeAccountId = viewerRes.viewer.id;
    }
    return viewerRes;
  }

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
        cooldownRemainingSec: 0,
        lastError: null
      }
    };
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== RES_SOURCE || !msg.requestId) return;

    const pending = pendingBridgeRequests.get(msg.requestId);
    if (!pending) return;
    pendingBridgeRequests.delete(msg.requestId);
    clearTimeout(pending.timer);
    pending.resolve(msg.result);
  });

  function callBridge(action, payload = {}, timeoutMs = 45000) {
    return new Promise((resolve) => {
      bridgeCounter += 1;
      const requestId = `igm_${Date.now()}_${bridgeCounter}`;
      const timer = setTimeout(() => {
        pendingBridgeRequests.delete(requestId);
        resolve({
          ok: false,
          status: 0,
          data: null,
          rawText: `Instagram page bridge timeout for ${action} (${timeoutMs}ms)`
        });
      }, timeoutMs);

      pendingBridgeRequests.set(requestId, { resolve, reject: resolve, timer });
      try {
        window.postMessage(
          {
            source: REQ_SOURCE,
            requestId,
            action,
            payload
          },
          window.location.origin
        );
      } catch (err) {
        clearTimeout(timer);
        pendingBridgeRequests.delete(requestId);
        resolve({
          ok: false,
          status: 0,
          data: null,
          rawText: err instanceof Error ? err.message : String(err)
        });
      }
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function sleepWithCountdown(totalMs, onTickSec, shouldAbort) {
    let remainingMs = Math.max(0, totalMs);
    while (remainingMs > 0) {
      if (shouldAbort()) return false;
      onTickSec(Math.ceil(remainingMs / 1000));
      const chunk = Math.min(1000, remainingMs);
      await sleep(chunk);
      remainingMs -= chunk;
    }
    onTickSec(0);
    return !shouldAbort();
  }

  async function getStorage(keys) {
    return chrome.storage.local.get(keys);
  }

  async function setStorage(obj) {
    return chrome.storage.local.set(obj);
  }

  async function getSettings() {
    const res = await getStorage([STORAGE_KEYS.SETTINGS]);
    return { ...DEFAULT_SETTINGS, ...(res[STORAGE_KEYS.SETTINGS] || {}) };
  }

  async function persistJobAndBroadcast() {
    try {
      await setStorage({ [STORAGE_KEYS.JOB_STATE]: runtime.job });
      chrome.runtime.sendMessage({
        type: MSG.STATE_UPDATED,
        job: runtime.job
      }).catch(() => {});
    } catch (_) {
      // Ignore broadcast errors when no UI listener is active
    }
    updateFloatingPill();
  }

  async function fetchFullFollowList(userId, listType, expectedTotal, settings) {
    const collected = [];
    const seenCursors = new Set();
    let maxId = null;
    let pageNum = 0;

    while (!runtime.scanCancelFlag) {
      pageNum += 1;
      const res = await callBridge('FETCH_PAGE', {
        userId,
        listType,
        maxId,
        count: 50,
        cookieAuth: runtime.lastCookieAuth
      });

      if (!res.ok) {
        const classified = classifyInstagramError(res.status, res.data, res.rawText);
        return { ok: false, error: classified, partialUsers: dedupeUsers(collected) };
      }

      for (const rawUser of res.users || []) {
        const normalized = normalizeUser(rawUser);
        if (normalized) collected.push(normalized);
      }

      const dedupedCount = dedupeUsers(collected).length;
      if (listType === 'following') {
        runtime.job.progress.followingFetched = dedupedCount;
        runtime.job.progress.followingTotal = expectedTotal;
      } else {
        runtime.job.progress.followersFetched = dedupedCount;
        runtime.job.progress.followersTotal = expectedTotal;
      }
      runtime.job.message = `Scanning ${listType} (page ${pageNum}, ${dedupedCount} loaded)...`;
      await persistJobAndBroadcast();

      if (!res.nextMaxId || seenCursors.has(res.nextMaxId)) {
        break;
      }
      seenCursors.add(res.nextMaxId);
      maxId = res.nextMaxId;

      const delayMs = computeJitterDelayMs(settings.scanPageDelayMinMs, settings.scanPageDelayMaxMs);
      const okToContinue = await sleepWithCountdown(
        delayMs,
        () => {},
        () => runtime.scanCancelFlag
      );
      if (!okToContinue) break;
    }

    return {
      ok: true,
      cancelled: runtime.scanCancelFlag,
      users: dedupeUsers(collected)
    };
  }

  async function runScan(cookieAuth) {
    if (cookieAuth) {
      runtime.lastCookieAuth = cookieAuth;
    }
    if (
      runtime.job.status === JOB_STATUS.SCANNING ||
      runtime.job.status === JOB_STATUS.RUNNING_QUEUE ||
      runtime.job.status === JOB_STATUS.COOLDOWN
    ) {
      return { ok: false, error: 'Another scan or unfollow job is already active.' };
    }

    runtime.scanCancelFlag = false;
    runtime.job = createIdleJob();
    runtime.job.status = JOB_STATUS.SCANNING;
    runtime.job.type = 'scan';
    runtime.job.startedAt = Date.now();
    runtime.job.message = 'Connecting to your Instagram session...';
    await persistJobAndBroadcast();

    const viewerRes = await resolveViewer(cookieAuth, true);
    if (!viewerRes.ok || !viewerRes.viewer) {
      const classified = classifyInstagramError(viewerRes.status, viewerRes.data, viewerRes.rawText);
      runtime.job.status = JOB_STATUS.ERROR_STOPPED;
      runtime.job.message = classified.message;
      runtime.job.progress.lastError = classified;
      await persistJobAndBroadcast();
      return { ok: false, error: classified.message };
    }

    const viewer = viewerRes.viewer;
    runtime.activeAccountId = viewer.id;
    runtime.job.accountId = viewer.id;
    await setStorage({ [STORAGE_KEYS.ACTIVE_USER_ID]: viewer.id });

    const settings = await getSettings();

    runtime.job.progress.phase = 'following';
    runtime.job.progress.followingTotal = viewer.followingCount;
    runtime.job.progress.followersTotal = viewer.followerCount;
    runtime.job.message = `Scanning who @${viewer.username} follows...`;
    await persistJobAndBroadcast();

    const followingResult = await fetchFullFollowList(
      viewer.id,
      'following',
      viewer.followingCount,
      settings
    );

    if (!followingResult.ok) {
      runtime.job.status = JOB_STATUS.ERROR_STOPPED;
      runtime.job.message = followingResult.error.message;
      runtime.job.progress.lastError = followingResult.error;
      await persistJobAndBroadcast();
      return { ok: false, error: followingResult.error.message };
    }

    if (followingResult.cancelled) {
      runtime.job.status = JOB_STATUS.IDLE;
      runtime.job.message = 'Scan stopped by user.';
      await persistJobAndBroadcast();
      return { ok: true, cancelled: true };
    }

    runtime.job.progress.phase = 'followers';
    runtime.job.message = `Scanning @${viewer.username}'s followers...`;
    await persistJobAndBroadcast();

    const followersResult = await fetchFullFollowList(
      viewer.id,
      'followers',
      viewer.followerCount,
      settings
    );

    if (!followersResult.ok) {
      runtime.job.status = JOB_STATUS.ERROR_STOPPED;
      runtime.job.message = followersResult.error.message;
      runtime.job.progress.lastError = followersResult.error;
      await persistJobAndBroadcast();
      return { ok: false, error: followersResult.error.message };
    }

    if (followersResult.cancelled) {
      runtime.job.status = JOB_STATUS.IDLE;
      runtime.job.message = 'Scan stopped by user.';
      await persistJobAndBroadcast();
      return { ok: true, cancelled: true };
    }

    const stored = await getStorage([STORAGE_KEYS.ACCOUNTS_DATA]);
    const accountsData = stored[STORAGE_KEYS.ACCOUNTS_DATA] || {};
    accountsData[viewer.id] = {
      viewer,
      following: followingResult.users,
      followers: followersResult.users,
      scannedAt: Date.now()
    };
    await setStorage({
      [STORAGE_KEYS.ACCOUNTS_DATA]: accountsData,
      [STORAGE_KEYS.ACTIVE_USER_ID]: viewer.id
    });

    runtime.job.status = JOB_STATUS.COMPLETED;
    runtime.job.progress.phase = 'done';
    runtime.job.message = `Scan complete for @${viewer.username}: ${followingResult.users.length} following, ${followersResult.users.length} followers.`;
    await persistJobAndBroadcast();

    return { ok: true, viewer };
  }

  async function appendActionLog(entry) {
    const res = await getStorage([STORAGE_KEYS.ACTION_LOG]);
    const logs = Array.isArray(res[STORAGE_KEYS.ACTION_LOG]) ? res[STORAGE_KEYS.ACTION_LOG] : [];
    logs.unshift(entry);
    if (logs.length > 1000) {
      logs.length = 1000;
    }
    await setStorage({ [STORAGE_KEYS.ACTION_LOG]: logs });
  }

  async function getTodayUnfollowCount(accountId) {
    const res = await getStorage([STORAGE_KEYS.DAILY_STATS]);
    const stats = res[STORAGE_KEYS.DAILY_STATS] || {};
    const dateKey = getLocalDateKey();
    return Number(stats[dateKey]?.[accountId] || 0);
  }

  async function incrementTodayUnfollowCount(accountId) {
    const res = await getStorage([STORAGE_KEYS.DAILY_STATS]);
    const stats = res[STORAGE_KEYS.DAILY_STATS] || {};
    const dateKey = getLocalDateKey();
    const cleaned = { [dateKey]: { ...(stats[dateKey] || {}) } };
    cleaned[dateKey][accountId] = Number(cleaned[dateKey][accountId] || 0) + 1;
    await setStorage({ [STORAGE_KEYS.DAILY_STATS]: cleaned });
    return cleaned[dateKey][accountId];
  }

  async function removeFollowingFromAccountCache(accountId, targetUserId) {
    const res = await getStorage([STORAGE_KEYS.ACCOUNTS_DATA]);
    const accountsData = res[STORAGE_KEYS.ACCOUNTS_DATA] || {};
    const account = accountsData[accountId];
    if (!account || !Array.isArray(account.following)) return;
    account.following = account.following.filter((u) => String(u.id) !== String(targetUserId));
    if (account.viewer && typeof account.viewer.followingCount === 'number') {
      account.viewer.followingCount = Math.max(0, account.viewer.followingCount - 1);
    }
    await setStorage({ [STORAGE_KEYS.ACCOUNTS_DATA]: accountsData });
  }

  async function addFollowingToAccountCache(accountId, userObj) {
    if (!userObj || !userObj.id) return;
    const res = await getStorage([STORAGE_KEYS.ACCOUNTS_DATA]);
    const accountsData = res[STORAGE_KEYS.ACCOUNTS_DATA] || {};
    const account = accountsData[accountId];
    if (!account || !Array.isArray(account.following)) return;
    if (!account.following.some((u) => String(u.id) === String(userObj.id))) {
      account.following.unshift(userObj);
      if (account.viewer && typeof account.viewer.followingCount === 'number') {
        account.viewer.followingCount += 1;
      }
      await setStorage({ [STORAGE_KEYS.ACCOUNTS_DATA]: accountsData });
    }
  }

  async function waitWhilePaused() {
    while (runtime.queuePauseFlag && !runtime.queueStopFlag) {
      await sleep(250);
    }
  }

  async function runUnfollowQueue(rawTargetIds, cookieAuth) {
    if (cookieAuth) {
      runtime.lastCookieAuth = cookieAuth;
    }
    if (
      runtime.job.status === JOB_STATUS.SCANNING ||
      runtime.job.status === JOB_STATUS.RUNNING_QUEUE ||
      runtime.job.status === JOB_STATUS.COOLDOWN
    ) {
      return { ok: false, error: 'Another operation is already running.' };
    }

    const viewerRes = await resolveViewer(cookieAuth, false);
    if (!viewerRes.ok || !viewerRes.viewer) {
      const classified = classifyInstagramError(viewerRes.status, viewerRes.data, viewerRes.rawText);
      return { ok: false, error: classified.message };
    }

    const viewer = viewerRes.viewer;
    const accountId = viewer.id;
    runtime.activeAccountId = accountId;

    const stored = await getStorage([
      STORAGE_KEYS.ACCOUNTS_DATA,
      STORAGE_KEYS.WHITELIST
    ]);
    const settings = await getSettings();
    const accountData = stored[STORAGE_KEYS.ACCOUNTS_DATA]?.[accountId];
    const whitelistAll = stored[STORAGE_KEYS.WHITELIST] || {};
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

    runtime.queueStopFlag = false;
    runtime.queuePauseFlag = false;
    runtime.job = createIdleJob();
    runtime.job.status = JOB_STATUS.RUNNING_QUEUE;
    runtime.job.type = 'unfollow_queue';
    runtime.job.accountId = accountId;
    runtime.job.startedAt = Date.now();
    runtime.job.progress.queueTotal = accepted.length;
    runtime.job.progress.queueSkipped = skipped.length;
    runtime.job.message = `Starting safe batch unfollow (${accepted.length} accounts)...`;
    await persistJobAndBroadcast();

    executeQueueLoop(accountId, accepted, userMap, settings).catch(() => {});
    return {
      ok: true,
      queuedCount: accepted.length,
      skippedCount: skipped.length
    };
  }

  async function executeQueueLoop(accountId, acceptedIds, userMap, settings) {
    let successInRun = 0;
    let consecutiveFailures = 0;

    for (let i = 0; i < acceptedIds.length; i += 1) {
      if (runtime.queueStopFlag) break;

      if (runtime.queuePauseFlag) {
        runtime.job.status = JOB_STATUS.PAUSED_QUEUE;
        runtime.job.message = 'Batch unfollow paused.';
        await persistJobAndBroadcast();
        await waitWhilePaused();
        if (runtime.queueStopFlag) break;
        runtime.job.status = JOB_STATUS.RUNNING_QUEUE;
      }

      const todayCount = await getTodayUnfollowCount(accountId);
      if (todayCount >= settings.dailyLimit) {
        runtime.job.status = JOB_STATUS.ERROR_STOPPED;
        runtime.job.message = `Paused at daily safety cap (${todayCount}/${settings.dailyLimit} unfollows today).`;
        await persistJobAndBroadcast();
        return;
      }

      const targetId = acceptedIds[i];
      const userObj = userMap.get(targetId) || { id: targetId, username: targetId, fullName: '' };
      runtime.job.progress.currentTargetUsername = userObj.username;
      runtime.job.message = `Unfollowing @${userObj.username} (${i + 1}/${acceptedIds.length})...`;
      await persistJobAndBroadcast();

      const res = await callBridge('UNFOLLOW', {
        userId: targetId,
        cookieAuth: runtime.lastCookieAuth
      });

      if (res.ok) {
        consecutiveFailures = 0;
        successInRun += 1;
        runtime.job.progress.queueCompleted += 1;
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
        const classified = classifyInstagramError(res.status, res.data, res.rawText);
        runtime.job.progress.queueFailed += 1;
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
          runtime.job.status = JOB_STATUS.ERROR_STOPPED;
          runtime.job.progress.lastError = classified;
          runtime.job.message = `Stopped safely: ${classified.message}`;
          await persistJobAndBroadcast();
          return;
        }
      }

      const remaining = acceptedIds.length - (i + 1);
      if (remaining <= 0 || runtime.queueStopFlag) break;

      if (shouldTakeBatchCooldown(successInRun, settings.batchSize, remaining)) {
        runtime.job.status = JOB_STATUS.COOLDOWN;
        runtime.job.message = `Taking a safety cooldown break (${Math.round(settings.batchCooldownMs / 1000)}s) to protect your account...`;
        await persistJobAndBroadcast();

        const okAfterCooldown = await sleepWithCountdown(
          settings.batchCooldownMs,
          async (sec) => {
            runtime.job.progress.cooldownRemainingSec = sec;
            await persistJobAndBroadcast();
          },
          () => runtime.queueStopFlag || runtime.queuePauseFlag
        );
        if (runtime.queuePauseFlag && !runtime.queueStopFlag) {
          runtime.job.status = JOB_STATUS.PAUSED_QUEUE;
          runtime.job.message = 'Batch unfollow paused.';
          await persistJobAndBroadcast();
          await waitWhilePaused();
        }
        if (!okAfterCooldown && runtime.queueStopFlag) break;
        runtime.job.status = JOB_STATUS.RUNNING_QUEUE;
      } else {
        const delayMs = computeJitterDelayMs(settings.minDelayMs, settings.maxDelayMs);
        await sleepWithCountdown(
          delayMs,
          async (sec) => {
            runtime.job.progress.nextActionInSec = sec;
            await persistJobAndBroadcast();
          },
          () => runtime.queueStopFlag || runtime.queuePauseFlag
        );
        if (runtime.queuePauseFlag && !runtime.queueStopFlag) {
          runtime.job.status = JOB_STATUS.PAUSED_QUEUE;
          runtime.job.message = 'Batch unfollow paused.';
          await persistJobAndBroadcast();
          await waitWhilePaused();
          if (!runtime.queueStopFlag) {
            runtime.job.status = JOB_STATUS.RUNNING_QUEUE;
          }
        }
      }
    }

    if (runtime.queueStopFlag) {
      runtime.job.status = JOB_STATUS.IDLE;
      runtime.job.message = `Stopped cleanly. Unfollowed ${runtime.job.progress.queueCompleted} account(s).`;
    } else {
      runtime.job.status = JOB_STATUS.COMPLETED;
      runtime.job.message = `Finished! Unfollowed ${runtime.job.progress.queueCompleted} account(s)${runtime.job.progress.queueFailed ? ` (${runtime.job.progress.queueFailed} failed)` : ''}.`;
    }
    runtime.job.progress.currentTargetUsername = '';
    runtime.job.progress.nextActionInSec = 0;
    runtime.job.progress.cooldownRemainingSec = 0;
    await persistJobAndBroadcast();
  }

  async function handleSingleAction(actionType, payload) {
    const viewerRes = await resolveViewer(payload?.cookieAuth, false);
    if (!viewerRes.ok || !viewerRes.viewer) {
      const classified = classifyInstagramError(viewerRes.status, viewerRes.data, viewerRes.rawText);
      return { ok: false, error: classified.message };
    }
    const accountId = viewerRes.viewer.id;
    const userObj = payload.user || { id: payload.userId, username: payload.username || payload.userId };

    if (actionType === 'UNFOLLOW') {
      const res = await callBridge('UNFOLLOW', {
        userId: userObj.id,
        cookieAuth: runtime.lastCookieAuth
      });
      if (!res.ok) {
        const classified = classifyInstagramError(res.status, res.data, res.rawText);
        await appendActionLog({
          id: userObj.id,
          accountId,
          username: userObj.username,
          fullName: userObj.fullName || '',
          action: 'unfollow',
          status: 'failed',
          errorCode: classified.code,
          errorMessage: classified.message,
          timestamp: Date.now()
        });
        return { ok: false, error: classified.message };
      }

      await removeFollowingFromAccountCache(accountId, userObj.id);
      await incrementTodayUnfollowCount(accountId);
      await appendActionLog({
        id: userObj.id,
        accountId,
        username: userObj.username,
        fullName: userObj.fullName || '',
        action: 'unfollow',
        status: 'success',
        timestamp: Date.now()
      });
      chrome.runtime.sendMessage({ type: MSG.STATE_UPDATED, job: runtime.job }).catch(() => {});
      updateFloatingPill();
      return { ok: true };
    }

    const res = await callBridge('FOLLOW', {
      userId: userObj.id,
      cookieAuth: runtime.lastCookieAuth
    });
    if (!res.ok) {
      const classified = classifyInstagramError(res.status, res.data, res.rawText);
      return { ok: false, error: classified.message };
    }

    await addFollowingToAccountCache(accountId, normalizeUser(userObj) || userObj);
    await appendActionLog({
      id: userObj.id,
      accountId,
      username: userObj.username,
      fullName: userObj.fullName || '',
      action: 'follow',
      status: 'success',
      timestamp: Date.now()
    });
    chrome.runtime.sendMessage({ type: MSG.STATE_UPDATED, job: runtime.job }).catch(() => {});
    updateFloatingPill();
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    (async () => {
      switch (message.type) {
        case MSG.PING_CONTENT:
          return { ok: true };

        case MSG.GET_STATUS: {
          const isBusy =
            runtime.job.status === JOB_STATUS.SCANNING ||
            runtime.job.status === JOB_STATUS.RUNNING_QUEUE ||
            runtime.job.status === JOB_STATUS.COOLDOWN;
          const viewerRes = await resolveViewer(
            message.cookieAuth,
            Boolean(message.forceRefresh) && !isBusy
          );
          if (viewerRes.ok && viewerRes.viewer) {
            await setStorage({ [STORAGE_KEYS.ACTIVE_USER_ID]: viewerRes.viewer.id });
          }
          return {
            ok: true,
            loggedIn: Boolean(viewerRes.ok && viewerRes.viewer),
            viewer: viewerRes.viewer || null,
            job: runtime.job
          };
        }

        case MSG.START_SCAN:
          return await runScan(message.cookieAuth);

        case MSG.STOP_SCAN:
          runtime.scanCancelFlag = true;
          return { ok: true };

        case MSG.START_UNFOLLOW_QUEUE:
          return await runUnfollowQueue(message.targetIds || [], message.cookieAuth);

        case MSG.PAUSE_QUEUE:
          runtime.queuePauseFlag = true;
          runtime.job.status = JOB_STATUS.PAUSED_QUEUE;
          runtime.job.message = 'Pausing queue...';
          await persistJobAndBroadcast();
          return { ok: true };

        case MSG.RESUME_QUEUE:
          runtime.queuePauseFlag = false;
          runtime.job.status = JOB_STATUS.RUNNING_QUEUE;
          runtime.job.message = 'Resuming batch unfollow...';
          await persistJobAndBroadcast();
          return { ok: true };

        case MSG.STOP_QUEUE:
          runtime.queueStopFlag = true;
          runtime.queuePauseFlag = false;
          return { ok: true };

        case MSG.DISMISS_JOB:
          if (
            runtime.job.status === JOB_STATUS.ERROR_STOPPED ||
            runtime.job.status === JOB_STATUS.COMPLETED
          ) {
            runtime.job = createIdleJob();
            await persistJobAndBroadcast();
          }
          return { ok: true };

        case MSG.EXEC_UNFOLLOW_STEP: {
          if (message.cookieAuth) {
            runtime.lastCookieAuth = message.cookieAuth;
          }
          return await callBridge('UNFOLLOW', {
            userId: message.userId,
            cookieAuth: runtime.lastCookieAuth
          });
        }

        case MSG.UNFOLLOW_SINGLE:
          return await handleSingleAction('UNFOLLOW', message);

        case MSG.FOLLOW_USER:
          return await handleSingleAction('FOLLOW', message);

        case MSG.SETTINGS_UPDATED:
          await updateFloatingPill();
          return { ok: true };

        default:
          return { ok: false, error: 'Unknown command' };
      }
    })()
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
      );

    return true;
  });

  // --- Subtle Shadow-DOM floating launcher on instagram.com ---
  let pillHost = null;
  let pillBadgeEl = null;

  async function updateFloatingPill() {
    const settings = await getSettings();
    if (!settings.showFloatingButton) {
      if (pillHost) {
        pillHost.remove();
        pillHost = null;
        pillBadgeEl = null;
      }
      return;
    }

    if (!pillHost && document.body) {
      const staleHost = document.getElementById('ig-orbit-launcher-host');
      if (staleHost) staleHost.remove();
      pillHost = document.createElement('div');
      pillHost.id = 'ig-orbit-launcher-host';
      const shadow = pillHost.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = `
        :host {
          all: initial;
          position: fixed;
          right: 20px;
          bottom: 20px;
          z-index: 2147483640;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .pill {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 9px 14px;
          border-radius: 999px;
          background: rgba(15, 17, 24, 0.92);
          color: #f8fafc;
          border: 1px solid rgba(255, 255, 255, 0.14);
          box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
          cursor: pointer;
          backdrop-filter: blur(12px);
          transition: transform 0.16s ease, border-color 0.16s ease;
          font-size: 13px;
          font-weight: 600;
        }
        .pill:hover {
          transform: translateY(-2px);
          border-color: rgba(244, 63, 94, 0.6);
        }
        .dot {
          width: 9px;
          height: 9px;
          border-radius: 50%;
          background: linear-gradient(135deg, #f59e0b, #ec4899, #8b5cf6);
          flex-shrink: 0;
        }
        .badge {
          background: rgba(244, 63, 94, 0.2);
          color: #fda4af;
          border: 1px solid rgba(244, 63, 94, 0.35);
          border-radius: 999px;
          padding: 2px 7px;
          font-size: 11px;
          font-weight: 700;
        }
        .badge.hidden {
          display: none;
        }
      `;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill';
      btn.title = 'Open IG Orbit Follower Manager';

      const dot = document.createElement('span');
      dot.className = 'dot';
      const label = document.createElement('span');
      label.textContent = 'IG Orbit';
      pillBadgeEl = document.createElement('span');
      pillBadgeEl.className = 'badge hidden';

      btn.appendChild(dot);
      btn.appendChild(label);
      btn.appendChild(pillBadgeEl);

      btn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: MSG.OPEN_DASHBOARD }).catch(() => {});
      });

      shadow.appendChild(style);
      shadow.appendChild(btn);
      document.body.appendChild(pillHost);
    }

    if (pillBadgeEl) {
      const res = await getStorage([
        STORAGE_KEYS.ACTIVE_USER_ID,
        STORAGE_KEYS.ACCOUNTS_DATA,
        STORAGE_KEYS.JOB_STATE
      ]);
      const activeId = runtime.activeAccountId || res[STORAGE_KEYS.ACTIVE_USER_ID];
      const account = activeId ? res[STORAGE_KEYS.ACCOUNTS_DATA]?.[activeId] : null;
      const activeJob =
        runtime.job.status === JOB_STATUS.SCANNING
          ? runtime.job
          : (res[STORAGE_KEYS.JOB_STATE] || runtime.job);

      if (activeJob.status === JOB_STATUS.RUNNING_QUEUE || activeJob.status === JOB_STATUS.COOLDOWN) {
        pillBadgeEl.textContent = `${activeJob.progress?.queueCompleted || 0}/${activeJob.progress?.queueTotal || 0}`;
        pillBadgeEl.classList.remove('hidden');
      } else if (activeJob.status === JOB_STATUS.SCANNING) {
        pillBadgeEl.textContent = 'Scanning…';
        pillBadgeEl.classList.remove('hidden');
      } else if (account && Array.isArray(account.following) && Array.isArray(account.followers)) {
        const followerSet = new Set(account.followers.map((u) => u.id));
        const nonFollowersCount = account.following.filter((u) => !followerSet.has(u.id)).length;
        pillBadgeEl.textContent = `${nonFollowersCount} non-followers`;
        pillBadgeEl.classList.remove('hidden');
      } else {
        pillBadgeEl.classList.add('hidden');
      }
    }
  }

  // Keep floating pill synced when background.js updates JOB_STATE or ACCOUNTS_DATA
  chrome.storage.onChanged.addListener((changes) => {
    if (changes[STORAGE_KEYS.JOB_STATE] || changes[STORAGE_KEYS.ACCOUNTS_DATA]) {
      updateFloatingPill();
    }
  });

  // Reset only stale SCANNING jobs left in storage from a closed/reloaded IG tab
  getStorage([STORAGE_KEYS.JOB_STATE]).then((res) => {
    const prev = res[STORAGE_KEYS.JOB_STATE];
    if (prev && prev.status === JOB_STATUS.SCANNING) {
      setStorage({ [STORAGE_KEYS.JOB_STATE]: createIdleJob() }).catch(() => {});
    }
  });

  // Initialize pill once DOM settles
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      updateFloatingPill();
    });
  } else {
    updateFloatingPill();
  }
})();
