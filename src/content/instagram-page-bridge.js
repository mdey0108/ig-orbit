(function () {
  'use strict';

  const BRIDGE_VERSION = '1.0.5';
  if (globalThis.__IGM_BRIDGE_VERSION__ === BRIDGE_VERSION) return;
  if (globalThis.__IGM_BRIDGE_LISTENER__) {
    window.removeEventListener('message', globalThis.__IGM_BRIDGE_LISTENER__);
  }
  globalThis.__IGM_BRIDGE_VERSION__ = BRIDGE_VERSION;
  globalThis.__IGM_PAGE_BRIDGE_LOADED__ = true;

  const IG_APP_ID = '936619743392459';
  const REQ_SOURCE = 'IGM_BRIDGE_REQ';
  const RES_SOURCE = 'IGM_BRIDGE_RES';

  let cachedWwwClaim = '';
  let cachedRolloutHash = '';
  let fallbackCsrfToken = '';
  const cachedDocIds = {};

  function getCookie(name) {
    const cookieStr = document.cookie || '';
    const parts = cookieStr.split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(name + '=')) {
        return decodeURIComponent(trimmed.slice(name.length + 1));
      }
    }
    return '';
  }

  function getCsrfToken() {
    const fromCookie = getCookie('csrftoken');
    if (fromCookie) return fromCookie;
    if (fallbackCsrfToken) return fallbackCsrfToken;

    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const txt = s.textContent || '';
        const match = txt.match(/"csrf_token"\s*:\s*"([^"]+)"/);
        if (match && match[1]) return match[1];
      }
    } catch (_) {
      // Ignore DOM scan fallback errors
    }
    return '';
  }

  function getWwwClaim() {
    if (cachedWwwClaim) return cachedWwwClaim;
    try {
      const stored = window.sessionStorage ? window.sessionStorage.getItem('www-claim-v2') : '';
      if (stored) {
        cachedWwwClaim = stored;
        return stored;
      }
    } catch (_) {
      // Ignore storage read errors
    }
    return '0';
  }

  function tryRequire(moduleName) {
    try {
      if (typeof window.require === 'function') {
        return window.require(moduleName);
      }
    } catch (_) {
      // Module not yet loaded in Bootloader
    }
    return null;
  }

  function tryRequireLazy(moduleName, timeoutMs = 1000) {
    return new Promise((resolve) => {
      const immediate = tryRequire(moduleName);
      if (immediate) {
        resolve(immediate);
        return;
      }
      if (typeof window.requireLazy !== 'function') {
        resolve(null);
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, timeoutMs);
      try {
        window.requireLazy([moduleName], (mod) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(mod || null);
          }
        });
      } catch (_) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      }
    });
  }

  function getRolloutHash() {
    if (cachedRolloutHash) return cachedRolloutHash;
    const siteData = tryRequire('SiteData');
    if (siteData && (siteData.server_revision || siteData.client_revision)) {
      cachedRolloutHash = String(siteData.server_revision || siteData.client_revision);
      return cachedRolloutHash;
    }
    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const txt = s.textContent || '';
        const match = txt.match(/"rollout_hash"\s*:\s*"([^"]+)"/);
        if (match && match[1]) {
          cachedRolloutHash = match[1];
          return cachedRolloutHash;
        }
      }
    } catch (_) {
      // Ignore
    }
    return '';
  }

  function getFbDtsg() {
    const dtsgMod = tryRequire('DTSGInitData') || tryRequire('DTSGInitialData');
    if (dtsgMod && dtsgMod.token) return String(dtsgMod.token);
    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const txt = s.textContent || '';
        const match =
          txt.match(/"DTSGInit(?:ial)?Data"\s*,\s*\[\]\s*,\s*\{[^}]*"token"\s*:\s*"([^"]+)"/) ||
          txt.match(/"dtsg"\s*:\s*\{\s*"token"\s*:\s*"([^"]+)"/);
        if (match && match[1]) return match[1];
      }
    } catch (_) {
      // Ignore
    }
    return '';
  }

  function getLsdToken() {
    const lsdMod = tryRequire('LSD');
    if (lsdMod && lsdMod.token) return String(lsdMod.token);
    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const txt = s.textContent || '';
        const match = txt.match(/"LSD"\s*,\s*\[\]\s*,\s*\{[^}]*"token"\s*:\s*"([^"]+)"/);
        if (match && match[1]) return match[1];
      }
    } catch (_) {
      // Ignore
    }
    return '';
  }

  function computeJazoest(token) {
    if (!token) return '';
    let sum = 0;
    for (let i = 0; i < token.length; i += 1) {
      sum += token.charCodeAt(i);
    }
    return `2${sum}`;
  }

  async function resolveMutationDocId(moduleName, fallbackId) {
    if (cachedDocIds[moduleName]) return cachedDocIds[moduleName];
    const mod = await tryRequireLazy(moduleName, 900);
    const id = mod?.params?.id;
    const resolved = id ? String(id) : fallbackId;
    cachedDocIds[moduleName] = resolved;
    return resolved;
  }

  function getPolarisViewerFromDom() {
    try {
      const scripts = document.querySelectorAll('script[type="application/json"], script:not([src])');
      for (const script of scripts) {
        const text = script.textContent || '';
        const idx = text.indexOf('"PolarisViewer"');
        if (idx === -1) continue;

        const slice = text.slice(idx, idx + 4500);
        const match = slice.match(
          /"PolarisViewer"\s*,\s*\[\]\s*,\s*\{\s*"data"\s*:\s*(\{.*?\}|null)\s*,\s*"id"\s*:\s*"?(\d+|null)"?/s
        );
        if (match) {
          const rawId = match[2] && match[2] !== 'null' ? String(match[2]) : '';
          let parsedData = null;
          if (match[1] && match[1] !== 'null') {
            try {
              parsedData = JSON.parse(match[1]);
            } catch (_) {
              parsedData = null;
            }
          }
          const id = String(parsedData?.id || parsedData?.pk || rawId || '').trim();
          const username = String(parsedData?.username || '').trim();
          if (id || username) {
            return {
              id,
              username,
              fullName: String(parsedData?.full_name || '').trim(),
              profilePicUrl: String(parsedData?.profile_pic_url || '').trim(),
              isPrivate: Boolean(parsedData?.is_private),
              isVerified: Boolean(parsedData?.is_verified)
            };
          }
        }
      }
    } catch (_) {
      // Ignore PolarisViewer parse errors
    }
    return null;
  }

  function getUsernameFromSidebarDom() {
    try {
      const reserved = new Set([
        'explore', 'reels', 'direct', 'accounts', 'stories', 'p', 'reel',
        'tv', 'nametag', 'directory', 'about', 'legal', 'privacy', 'api'
      ]);

      // Look for nav avatar image alt like "username's profile picture"
      const imgs = document.querySelectorAll('nav img[alt], a[role="link"] img[alt]');
      for (const img of imgs) {
        const alt = (img.getAttribute('alt') || '').trim();
        const m = alt.match(/^([a-zA-Z0-9._]+)'s profile picture/i);
        if (m && m[1] && !reserved.has(m[1].toLowerCase())) {
          return m[1];
        }
        const link = img.closest('a[href^="/"]');
        if (link) {
          const href = (link.getAttribute('href') || '').split('?')[0].replace(/^\/|\/$/g, '');
          if (href && !href.includes('/') && !reserved.has(href.toLowerCase())) {
            return href;
          }
        }
      }
    } catch (_) {
      // Ignore DOM errors
    }
    return '';
  }

  function getViewerIdFromDomOrCookie(cookieUserId) {
    const fromCookie = getCookie('ds_user_id');
    if (fromCookie) return fromCookie;
    if (cookieUserId) return String(cookieUserId);

    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const txt = s.textContent || '';
        const viewerMatch =
          txt.match(/"viewerId"\s*:\s*"(\d+)"/) ||
          txt.match(/"ds_user_id"\s*:\s*"(\d+)"/);
        if (viewerMatch && viewerMatch[1]) return viewerMatch[1];
      }
    } catch (_) {
      // Ignore
    }
    return '';
  }

  function buildHeaders(includeFormContentType = false) {
    const headers = {
      'X-IG-App-ID': IG_APP_ID,
      'X-IG-WWW-Claim': getWwwClaim(),
      'X-ASBD-ID': '129477',
      'X-Requested-With': 'XMLHttpRequest',
      Accept: '*/*'
    };
    const csrf = getCsrfToken();
    if (csrf) {
      headers['X-CSRFToken'] = csrf;
    }
    const rollout = getRolloutHash();
    if (rollout) {
      headers['X-Instagram-AJAX'] = rollout;
    }
    if (includeFormContentType) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    return headers;
  }

  function parseInstagramJson(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    const cleaned = rawText
      .replace(/^\s*(?:for\s*\(\s*;\s*;\s*\)\s*;?|while\s*\(\s*1\s*\)\s*;?|\)\]\}'[,\n]?)\s*/, '')
      .trim();
    if (!cleaned || cleaned.startsWith('<')) return null;

    try {
      return JSON.parse(cleaned);
    } catch (_) {
      const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > 1) {
        const parsedObjects = [];
        for (const line of lines) {
          try {
            const obj = JSON.parse(line);
            if (obj && typeof obj === 'object') parsedObjects.push(obj);
          } catch (_) {
            // Skip non-JSON line
          }
        }
        if (parsedObjects.length) {
          return (
            parsedObjects.find((o) => o.friendship_status || o.status || o.data || o.errors) ||
            parsedObjects[0]
          );
        }
      }
      return null;
    }
  }

  async function apiFetchJson(url, options = {}, timeoutMs = 12000) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await fetch(url, {
        credentials: 'include',
        ...(controller ? { signal: controller.signal } : {}),
        ...options
      });
      const claimHeader = response.headers.get('x-ig-set-www-claim');
      if (claimHeader) {
        cachedWwwClaim = claimHeader;
      }
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const rawText = await response.text();
      const data = parseInstagramJson(rawText);
      return {
        ok: response.ok,
        status: response.status,
        contentType,
        redirected: Boolean(response.redirected),
        responseUrl: response.url || url,
        data,
        rawText: rawText ? rawText.slice(0, 400) : ''
      };
    } catch (err) {
      const aborted = err && err.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        contentType: '',
        redirected: false,
        responseUrl: url,
        data: null,
        rawText: aborted ? `Request timeout after ${timeoutMs}ms` : (err?.message || String(err))
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function formatViewerUser(raw, fallbackId) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.pk ?? raw.id ?? fallbackId ?? '').trim();
    const username = String(raw.username || '').trim();
    if (!id || !username) return null;
    return {
      id,
      username,
      fullName: String(raw.full_name || '').trim(),
      profilePicUrl: String(raw.profile_pic_url || '').trim(),
      followerCount: typeof raw.follower_count === 'number' ? raw.follower_count : null,
      followingCount: typeof raw.following_count === 'number' ? raw.following_count : null,
      isPrivate: Boolean(raw.is_private),
      isVerified: Boolean(raw.is_verified)
    };
  }

  async function handleGetViewer(payload) {
    const cookieAuth = payload?.cookieAuth || {};
    if (cookieAuth.csrftoken && !fallbackCsrfToken) {
      fallbackCsrfToken = String(cookieAuth.csrftoken);
    }

    const polaris = getPolarisViewerFromDom();
    const domUsername = polaris?.username || getUsernameFromSidebarDom();
    let resolvedId = polaris?.id || getViewerIdFromDomOrCookie(cookieAuth.dsUserId);
    let viewer = polaris && polaris.id && polaris.username
      ? {
          id: polaris.id,
          username: polaris.username,
          fullName: polaris.fullName || '',
          profilePicUrl: polaris.profilePicUrl || '',
          followerCount: null,
          followingCount: null,
          isPrivate: Boolean(polaris.isPrivate),
          isVerified: Boolean(polaris.isVerified)
        }
      : null;

    let username = viewer?.username || domUsername || '';

    // 1. Try Instagram's web edit form endpoint (very reliable for logged-in web sessions)
    if (!username || !resolvedId) {
      const formRes = await apiFetchJson('/api/v1/accounts/edit/web_form_data/', {
        method: 'GET',
        headers: buildHeaders(false)
      });
      if (formRes.ok && formRes.data?.form_data) {
        const fd = formRes.data.form_data;
        if (fd.username) username = String(fd.username).trim();
        if (!resolvedId && fd.id) resolvedId = String(fd.id).trim();
        if (!viewer && resolvedId && username) {
          viewer = {
            id: resolvedId,
            username,
            fullName: String(fd.first_name || '').trim(),
            profilePicUrl: '',
            followerCount: null,
            followingCount: null,
            isPrivate: false,
            isVerified: false
          };
        }
      }
    }

    // 2. Try web_profile_info if we know username (fills counts + avatar + numeric id)
    if (username && (!viewer || viewer.followerCount === null)) {
      const wpRes = await apiFetchJson(
        `/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
        { method: 'GET', headers: buildHeaders(false) }
      );
      const wpUser = wpRes.data?.data?.user;
      if (wpRes.ok && wpUser) {
        resolvedId = String(wpUser.id || resolvedId || '').trim();
        viewer = {
          id: resolvedId,
          username: wpUser.username || username,
          fullName: wpUser.full_name || viewer?.fullName || '',
          profilePicUrl: wpUser.profile_pic_url || viewer?.profilePicUrl || '',
          followerCount: wpUser.edge_followed_by?.count ?? viewer?.followerCount ?? null,
          followingCount: wpUser.edge_follow?.count ?? viewer?.followingCount ?? null,
          isPrivate: Boolean(wpUser.is_private ?? viewer?.isPrivate),
          isVerified: Boolean(wpUser.is_verified ?? viewer?.isVerified)
        };
      }
    }

    // 3. Try /api/v1/users/{id}/info/ strictly as non-fatal enrichment when we still lack details
    if (resolvedId && (!viewer || viewer.followerCount === null || !viewer.username)) {
      const infoRes = await apiFetchJson(`/api/v1/users/${encodeURIComponent(resolvedId)}/info/`, {
        method: 'GET',
        headers: buildHeaders(false)
      });
      if (infoRes.ok && infoRes.data?.user) {
        const enriched = formatViewerUser(infoRes.data.user, resolvedId);
        if (enriched) {
          viewer = enriched;
          username = enriched.username;
        }
      }
    }

    // 4. Legacy fallback: /api/v1/accounts/current_user/?edit=true
    if (!viewer || !viewer.id || !viewer.username) {
      const currentRes = await apiFetchJson('/api/v1/accounts/current_user/?edit=true', {
        method: 'GET',
        headers: buildHeaders(false)
      });
      if (currentRes.ok && currentRes.data?.user) {
        const cur = formatViewerUser(currentRes.data.user, resolvedId);
        if (cur) {
          viewer = cur;
          resolvedId = cur.id;
          username = cur.username;
        }
      }
    }

    // 5. If cookie/session confirms logged in with ds_user_id even when metadata endpoints throttle, allow proceeding!
    if ((!viewer || !viewer.id) && resolvedId && (cookieAuth.hasSessionCookie || getCookie('ds_user_id'))) {
      viewer = {
        id: resolvedId,
        username: username || `user_${resolvedId}`,
        fullName: '',
        profilePicUrl: '',
        followerCount: null,
        followingCount: null,
        isPrivate: false,
        isVerified: false
      };
    }

    if (viewer && viewer.id) {
      return { ok: true, status: 200, viewer };
    }

    return {
      ok: false,
      status: 401,
      data: null,
      rawText: 'Could not detect an active Instagram login session.'
    };
  }

  async function handleFetchPage(payload) {
    const { userId, listType, maxId, count = 50, cookieAuth } = payload || {};
    if (cookieAuth?.csrftoken && !fallbackCsrfToken) {
      fallbackCsrfToken = String(cookieAuth.csrftoken);
    }
    if (!userId || (listType !== 'followers' && listType !== 'following')) {
      return { ok: false, status: 400, rawText: 'Invalid fetch page request' };
    }

    const params = new URLSearchParams({ count: String(count) });
    if (listType === 'followers') {
      params.set('search_surface', 'follow_list_page');
    }
    if (maxId) {
      params.set('max_id', String(maxId));
    }

    const url = `/api/v1/friendships/${encodeURIComponent(userId)}/${listType}/?${params.toString()}`;
    const res = await apiFetchJson(url, {
      method: 'GET',
      headers: buildHeaders(false)
    });

    if (!res.ok || (res.data && res.data.status === 'fail')) {
      return {
        ok: false,
        status: res.status || 400,
        data: res.data,
        rawText: res.rawText
      };
    }

    const data = res.data || {};
    const users = Array.isArray(data.users) ? data.users : [];
    const nextMaxId = data.next_max_id ? String(data.next_max_id) : null;

    return {
      ok: true,
      status: res.status,
      users,
      nextMaxId,
      bigList: Boolean(data.big_list)
    };
  }

  function isStopImmediatelyStatus(status, data) {
    if (status === 401 || status === 429) return true;
    if (data && (data.feedback_required || data.challenge || data.checkpoint_url)) return true;
    const msg = String(data?.message || '').toLowerCase();
    return msg.includes('login_required') || msg.includes('feedback_required') || msg.includes('challenge');
  }

  function isConfirmedFriendshipResult(actionType, res) {
    if (!res || !res.ok || !res.data || typeof res.data !== 'object') return false;
    if (res.data.status === 'fail' || (Array.isArray(res.data.errors) && res.data.errors.length)) {
      return false;
    }
    if (actionType === 'UNFOLLOW') {
      if (res.data.friendship_status) {
        return res.data.friendship_status.following === false;
      }
      if (res.data.status === 'ok') return true;
      if (res.data.data && !res.data.errors) return true;
      return false;
    }
    if (actionType === 'FOLLOW') {
      if (res.data.friendship_status) {
        return Boolean(res.data.friendship_status.following || res.data.friendship_status.outgoing_request);
      }
      if (res.data.status === 'ok') return true;
      if (res.data.data && !res.data.errors) return true;
      return false;
    }
    return false;
  }

  async function executeGraphqlUnfollow(targetUserId, cookieAuth) {
    const docId = await resolveMutationDocId('usePolarisUnfollowMutation.graphql', '27789106940691111');
    const dtsg = getFbDtsg();
    const lsd = getLsdToken();
    const rev = getRolloutHash();
    const viewerId = getViewerIdFromDomOrCookie(cookieAuth?.dsUserId) || '0';
    const jazoest = computeJazoest(dtsg || lsd || getCsrfToken());

    const buildGqlRequest = (varsObj) => {
      const params = new URLSearchParams({
        av: viewerId,
        __user: '0',
        __a: '1',
        fb_api_caller_class: 'RelayModern',
        fb_api_req_friendly_name: 'usePolarisUnfollowMutation',
        variables: JSON.stringify(varsObj),
        server_timestamps: 'true',
        doc_id: docId
      });
      if (dtsg) params.set('fb_dtsg', dtsg);
      if (lsd) params.set('lsd', lsd);
      if (jazoest) params.set('jazoest', jazoest);
      if (rev) {
        params.set('__rev', rev);
        params.set('__spin_r', rev);
      }

      const headers = buildHeaders(true);
      headers['X-FB-Friendly-Name'] = 'usePolarisUnfollowMutation';
      if (lsd) headers['X-FB-LSD'] = lsd;

      return apiFetchJson('/api/graphql', {
        method: 'POST',
        headers,
        body: params.toString()
      });
    };

    const primaryVars = {
      target_user_id: targetUserId,
      container_module: 'profile',
      nav_chain: 'PolarisProfilePostsTabRoot:profilePage:1:via_cold_start'
    };
    let res = await buildGqlRequest(primaryVars);
    if (isConfirmedFriendshipResult('UNFOLLOW', res) || isStopImmediatelyStatus(res.status, res.data)) {
      return res;
    }

    // Some Instagram builds expect { user_id } instead of { target_user_id }
    const errText = JSON.stringify(res.data?.errors || res.rawText || '').toLowerCase();
    if (errText.includes('user_id') || errText.includes('variable') || errText.includes('missing')) {
      const altRes = await buildGqlRequest({ user_id: targetUserId });
      if (isConfirmedFriendshipResult('UNFOLLOW', altRes) || isStopImmediatelyStatus(altRes.status, altRes.data)) {
        return altRes;
      }
    }
    return res;
  }

  async function handleFriendshipAction(actionType, payload) {
    if (payload?.cookieAuth?.csrftoken) {
      fallbackCsrfToken = String(payload.cookieAuth.csrftoken);
    }
    const targetUserId = payload && payload.userId ? String(payload.userId) : '';
    if (!targetUserId) {
      return { ok: false, status: 400, rawText: 'Missing target userId' };
    }

    const encodedId = encodeURIComponent(targetUserId);
    const webVerb = actionType === 'FOLLOW' ? 'follow' : 'unfollow';
    const legacyVerb = actionType === 'FOLLOW' ? 'create' : 'destroy';
    const attempts = [];

    const summarizeAttempt = (tier, r) => {
      let snippet = (r?.rawText || '').replace(/\s+/g, ' ').trim();
      if (snippet.startsWith('<')) {
        snippet = '[HTML page]';
      } else {
        snippet = snippet.slice(0, 110);
      }
      attempts.push(`${tier}:${r?.status || 0}${r?.redirected ? '->' + r.responseUrl : ''}${snippet ? ':' + snippet : ''}`);
    };

    // 1. Instagram Web GraphQL mutation (usePolarisUnfollowMutation)
    let gqlRes = null;
    if (actionType === 'UNFOLLOW') {
      gqlRes = await executeGraphqlUnfollow(targetUserId, payload?.cookieAuth);
      if (isConfirmedFriendshipResult(actionType, gqlRes)) {
        return { ok: true, status: gqlRes.status, data: gqlRes.data, rawText: gqlRes.rawText };
      }
      if (isStopImmediatelyStatus(gqlRes.status, gqlRes.data)) {
        return { ok: false, status: gqlRes.status, data: gqlRes.data, rawText: gqlRes.rawText };
      }
      summarizeAttempt('gql', gqlRes);
    }

    // 2. Friendships REST endpoint (/api/v1/friendships/destroy|create/{id}/)
    const restUrl = `/api/v1/friendships/${legacyVerb}/${encodedId}/`;
    const restBody = new URLSearchParams({
      container_module: 'profile',
      user_id: targetUserId
    }).toString();
    let restRes = await apiFetchJson(restUrl, {
      method: 'POST',
      headers: buildHeaders(true),
      body: restBody
    });
    if (!isConfirmedFriendshipResult(actionType, restRes) && restRes.status === 400) {
      restRes = await apiFetchJson(restUrl, {
        method: 'POST',
        headers: buildHeaders(true),
        body: ''
      });
    }
    if (isConfirmedFriendshipResult(actionType, restRes)) {
      return { ok: true, status: restRes.status, data: restRes.data, rawText: restRes.rawText };
    }
    if (isStopImmediatelyStatus(restRes.status, restRes.data)) {
      return { ok: false, status: restRes.status, data: restRes.data, rawText: restRes.rawText };
    }
    summarizeAttempt('rest', restRes);

    // 3. Legacy web friendships fallback (/api/v1/web/friendships/{id}/unfollow|follow/)
    const webUrl = `/api/v1/web/friendships/${encodedId}/${webVerb}/`;
    const webRes = await apiFetchJson(webUrl, {
      method: 'POST',
      headers: buildHeaders(true),
      body: ''
    });
    if (isConfirmedFriendshipResult(actionType, webRes)) {
      return { ok: true, status: webRes.status, data: webRes.data, rawText: webRes.rawText };
    }
    if (isStopImmediatelyStatus(webRes.status, webRes.data)) {
      return { ok: false, status: webRes.status, data: webRes.data, rawText: webRes.rawText };
    }
    summarizeAttempt('web', webRes);

    const candidates = [restRes, gqlRes, webRes].filter(Boolean);
    const bestErr =
      candidates.find((r) => r.data && (r.data.message || r.data.feedback_message)) ||
      candidates.find((r) => r.status && r.status !== 200 && r.status !== 404) ||
      candidates[0];

    return {
      ok: false,
      status: bestErr?.status || 400,
      data: bestErr?.data || null,
      rawText: attempts.join(' | ') || bestErr?.rawText || 'Unfollow request failed'
    };
  }

  async function handleShowMany(payload) {
    if (payload?.cookieAuth?.csrftoken && !fallbackCsrfToken) {
      fallbackCsrfToken = String(payload.cookieAuth.csrftoken);
    }
    const userIds = Array.isArray(payload?.userIds) ? payload.userIds.map(String) : [];
    if (!userIds.length) {
      return { ok: true, status: 200, friendshipStatuses: {} };
    }

    const body = new URLSearchParams({
      user_ids: userIds.join(',')
    }).toString();

    const res = await apiFetchJson('/api/v1/friendships/show_many/', {
      method: 'POST',
      headers: buildHeaders(true),
      body
    });

    if (!res.ok || (res.data && res.data.status === 'fail')) {
      return { ok: false, status: res.status || 400, data: res.data, rawText: res.rawText };
    }

    return {
      ok: true,
      status: res.status,
      friendshipStatuses: res.data?.friendship_statuses || {}
    };
  }

  const bridgeMessageListener = async (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== REQ_SOURCE || !msg.requestId) return;

    const { requestId, action, payload } = msg;
    let result;

    try {
      switch (action) {
        case 'GET_VIEWER':
          result = await handleGetViewer(payload);
          break;
        case 'FETCH_PAGE':
          result = await handleFetchPage(payload);
          break;
        case 'UNFOLLOW':
          result = await handleFriendshipAction('UNFOLLOW', payload);
          break;
        case 'FOLLOW':
          result = await handleFriendshipAction('FOLLOW', payload);
          break;
        case 'SHOW_MANY':
          result = await handleShowMany(payload);
          break;
        default:
          result = { ok: false, status: 400, rawText: `Unsupported bridge action: ${action}` };
      }
    } catch (err) {
      result = {
        ok: false,
        status: 0,
        rawText: err instanceof Error ? err.message : String(err)
      };
    }

    window.postMessage(
      {
        source: RES_SOURCE,
        requestId,
        result
      },
      window.location.origin
    );
  };
  globalThis.__IGM_BRIDGE_LISTENER__ = bridgeMessageListener;
  window.addEventListener('message', bridgeMessageListener);
})();
