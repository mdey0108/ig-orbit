importScripts('../shared/constants.js', '../shared/logic.js');

const { STORAGE_KEYS, MSG, JOB_STATUS } = globalThis.IGMConstants;
const { computeRelationshipSets } = globalThis.IGMLogic;

const INSTAGRAM_URL_PATTERNS = [
  'https://www.instagram.com/*',
  'https://instagram.com/*'
];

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

    const job = data[STORAGE_KEYS.JOB_STATE];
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
  MSG.GET_STATUS,
  MSG.START_SCAN,
  MSG.STOP_SCAN,
  MSG.START_UNFOLLOW_QUEUE,
  MSG.PAUSE_QUEUE,
  MSG.RESUME_QUEUE,
  MSG.STOP_QUEUE,
  MSG.DISMISS_JOB,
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

chrome.storage.onChanged.addListener(() => {
  refreshActionBadge();
});

chrome.runtime.onInstalled.addListener(() => {
  refreshActionBadge();
});

refreshActionBadge();
