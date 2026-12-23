(function (root) {
  'use strict';

  /**
   * Normalize a raw Instagram user object from REST/GraphQL payloads
   * into a compact, consistent structure safe for storage and UI rendering.
   */
  function normalizeUser(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const rawId = raw.pk ?? raw.id ?? raw.pk_id ?? raw.user_id;
    const id = rawId !== undefined && rawId !== null ? String(rawId).trim() : '';
    const username = String(raw.username || '').trim();
    if (!id || !username) return null;

    return {
      id,
      username,
      fullName: String(raw.full_name || raw.fullName || '').trim(),
      profilePicUrl: String(raw.profile_pic_url || raw.profilePicUrl || '').trim(),
      isVerified: Boolean(raw.is_verified ?? raw.isVerified),
      isPrivate: Boolean(raw.is_private ?? raw.isPrivate)
    };
  }

  /**
   * Deduplicate user arrays by stable string ID while preserving first-seen order.
   */
  function dedupeUsers(users) {
    const map = new Map();
    if (!Array.isArray(users)) return [];
    for (const item of users) {
      const normalized = item && item.id && item.username ? item : normalizeUser(item);
      if (!normalized) continue;
      if (!map.has(normalized.id)) {
        map.set(normalized.id, normalized);
      }
    }
    return Array.from(map.values());
  }

  /**
   * Compute relationship buckets from followers and following lists.
   * - notFollowingBack: users in `following` who are NOT in `followers`
   * - fans: users in `followers` who are NOT in `following`
   * - mutuals: users present in BOTH lists
   */
  function computeRelationshipSets(followersInput, followingInput, whitelistIdsInput) {
    const followers = dedupeUsers(followersInput);
    const following = dedupeUsers(followingInput);
    const whitelistSet = new Set(
      Array.isArray(whitelistIdsInput) ? whitelistIdsInput.map((v) => String(v)) : []
    );

    const followerIds = new Set(followers.map((u) => u.id));
    const followingIds = new Set(following.map((u) => u.id));

    const annotate = (u) => ({
      ...u,
      isWhitelisted: whitelistSet.has(u.id),
      followsYou: followerIds.has(u.id),
      youFollow: followingIds.has(u.id)
    });

    const notFollowingBack = [];
    const mutuals = [];
    for (const u of following) {
      const enriched = annotate(u);
      if (followerIds.has(u.id)) {
        mutuals.push(enriched);
      } else {
        notFollowingBack.push(enriched);
      }
    }

    const fans = [];
    for (const u of followers) {
      if (!followingIds.has(u.id)) {
        fans.push(annotate(u));
      }
    }

    const whitelistedUsers = following
      .filter((u) => whitelistSet.has(u.id))
      .map(annotate);

    return {
      followers: followers.map(annotate),
      following: following.map(annotate),
      notFollowingBack,
      mutuals,
      fans,
      whitelistedUsers,
      stats: {
        followersCount: followers.length,
        followingCount: following.length,
        notFollowingBackCount: notFollowingBack.length,
        mutualsCount: mutuals.length,
        fansCount: fans.length,
        whitelistedCount: whitelistedUsers.length
      }
    };
  }

  /**
   * Filter and sort a list of enriched user records for the dashboard table.
   */
  function filterUsers(users, options = {}) {
    if (!Array.isArray(users)) return [];
    const {
      query = '',
      hideWhitelisted = false,
      hideVerified = false,
      hidePrivate = false,
      onlyVerified = false,
      sortBy = 'default'
    } = options;

    const needle = String(query).trim().toLowerCase().replace(/^@/, '');

    const filtered = users.filter((u) => {
      if (!u) return false;
      if (hideWhitelisted && u.isWhitelisted) return false;
      if (hideVerified && u.isVerified) return false;
      if (hidePrivate && u.isPrivate) return false;
      if (onlyVerified && !u.isVerified) return false;
      if (needle) {
        const handleMatch = u.username.toLowerCase().includes(needle);
        const nameMatch = (u.fullName || '').toLowerCase().includes(needle);
        if (!handleMatch && !nameMatch) return false;
      }
      return true;
    });

    if (sortBy === 'username_asc') {
      return [...filtered].sort((a, b) => a.username.localeCompare(b.username));
    }
    if (sortBy === 'username_desc') {
      return [...filtered].sort((a, b) => b.username.localeCompare(a.username));
    }
    if (sortBy === 'name_asc') {
      return [...filtered].sort((a, b) =>
        (a.fullName || a.username).localeCompare(b.fullName || b.username)
      );
    }
    return filtered;
  }

  /**
   * Filter candidate target IDs before unfollowing so whitelisted accounts
   * are strictly excluded even if selected programmatically.
   */
  function filterUnfollowTargets(targetIds, whitelistIds, skipVerified, userMap) {
    const whitelistSet = new Set((whitelistIds || []).map((id) => String(id)));
    const seen = new Set();
    const accepted = [];
    const skipped = [];

    for (const rawId of targetIds || []) {
      const id = String(rawId);
      if (seen.has(id)) continue;
      seen.add(id);

      if (whitelistSet.has(id)) {
        skipped.push({ id, reason: 'whitelisted' });
        continue;
      }
      const user = userMap && typeof userMap.get === 'function' ? userMap.get(id) : userMap?.[id];
      if (skipVerified && user && user.isVerified) {
        skipped.push({ id, reason: 'verified_protected' });
        continue;
      }
      accepted.push(id);
    }

    return { accepted, skipped };
  }

  /**
   * Parse Instagram / Meta web API responses, stripping anti-JSON-hijacking prefixes
   * such as `for (;;);`, `while(1);`, or `)]}',` and handling NDJSON streaming lines.
   */
  function parseInstagramJson(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    const cleaned = rawText
      .replace(/^\s*(?:for\s*\(\s*;\s*;\s*\)\s*;?|while\s*\(\s*1\s*\)\s*;?|\)\]\}'[,\n]?)\s*/, '')
      .trim();
    if (!cleaned || cleaned.startsWith('<')) return null;

    try {
      return JSON.parse(cleaned);
    } catch (_) {
      // Try NDJSON (Meta Relay streaming returns newline-delimited JSON objects)
      const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > 1) {
        const parsedObjects = [];
        for (const line of lines) {
          try {
            const obj = JSON.parse(line);
            if (obj && typeof obj === 'object') parsedObjects.push(obj);
          } catch (_) {
            // Skip malformed line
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

  /**
   * Classify an Instagram HTTP / JSON error response into actionable control flags.
   */
  function classifyInstagramError(status, payload, rawText) {
    const snippet = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 320);
    const messageText = String(
      (payload && (payload.message || payload.error_title || payload.feedback_message)) ||
        rawText ||
        ''
    ).toLowerCase();
    const feedbackRequired =
      Boolean(payload && payload.feedback_required) ||
      messageText.includes('feedback_required') ||
      messageText.includes('try again later') ||
      messageText.includes('limit how often');
    const challengeRequired =
      Boolean(payload && (payload.challenge || payload.checkpoint_url)) ||
      messageText.includes('challenge_required') ||
      messageText.includes('checkpoint_required') ||
      messageText.includes('/challenge');
    const loginRequired =
      status === 401 ||
      messageText.includes('login_required') ||
      messageText.includes('user not logged in') ||
      messageText.includes('/accounts/login');

    if (loginRequired) {
      return {
        code: 'LOGIN_REQUIRED',
        fatal: true,
        pauseRecommended: true,
        message: 'Instagram session expired or logged out. Please sign in on instagram.com and try again.'
      };
    }

    if (challengeRequired) {
      return {
        code: 'CHALLENGE_REQUIRED',
        fatal: true,
        pauseRecommended: true,
        message: 'Instagram requested an account verification checkpoint. Complete it on instagram.com before continuing.'
      };
    }

    if (status === 429 || feedbackRequired) {
      return {
        code: 'RATE_LIMITED',
        fatal: true,
        pauseRecommended: true,
        message: 'Instagram temporarily rate-limited requests. Paused safely to protect your account — wait 15–30 minutes before resuming.'
      };
    }

    if (status === 403) {
      return {
        code: 'FORBIDDEN',
        fatal: true,
        pauseRecommended: true,
        message: 'Instagram rejected the request (403 CSRF/session check). Refresh instagram.com and try again.'
      };
    }

    if (status === 404) {
      return {
        code: 'NOT_FOUND',
        fatal: false,
        pauseRecommended: false,
        message: 'Account or endpoint not found (user may have deactivated or changed handle).'
      };
    }

    if (status === 200 && !payload) {
      const looksHtml = snippet.startsWith('<');
      return {
        code: looksHtml ? 'HTML_RESPONSE' : 'UNEXPECTED_HTTP_200',
        fatal: true,
        pauseRecommended: true,
        message: looksHtml
          ? 'Instagram returned a web page instead of API data (try refreshing instagram.com or check if a challenge popped up).'
          : `Unexpected HTTP 200 response from Instagram${snippet ? `: ${snippet}` : '.'}`
      };
    }

    return {
      code: status ? `HTTP_${status}` : 'NETWORK_ERROR',
      fatal: status >= 500 || !status,
      pauseRecommended: status >= 500 || !status,
      message:
        (payload && payload.message) ||
        (status
          ? `Instagram returned HTTP ${status}${snippet ? ` (${snippet})` : '.'}`
          : 'Network error reaching Instagram.')
    };
  }

  /**
   * Compute randomized delay (ms) between actions to mimic natural pacing.
   */
  function computeJitterDelayMs(minMs, maxMs, rng = Math.random) {
    const low = Math.max(250, Number(minMs) || 5000);
    const high = Math.max(low, Number(maxMs) || low);
    return Math.round(low + rng() * (high - low));
  }

  /**
   * Determine if a batch cooldown break should occur after `completedCount` actions.
   */
  function shouldTakeBatchCooldown(completedCount, batchSize, remainingCount) {
    const size = Number(batchSize) || 0;
    if (size <= 0 || completedCount <= 0 || remainingCount <= 0) return false;
    return completedCount % size === 0;
  }

  /**
   * Estimate safe completion time in seconds for a batch unfollow queue.
   */
  function estimateQueueDurationSeconds(count, settings) {
    if (!count || count <= 0) return 0;
    const avgDelayMs =
      ((Number(settings.minDelayMs) || 5000) + (Number(settings.maxDelayMs) || 9000)) / 2;
    const batchSize = Math.max(1, Number(settings.batchSize) || 15);
    const cooldownMs = Number(settings.batchCooldownMs) || 45000;
    const cooldownCount = Math.floor(Math.max(0, count - 1) / batchSize);
    return Math.round((count * avgDelayMs + cooldownCount * cooldownMs) / 1000);
  }

  /**
   * Escape a CSV cell cleanly and guard against spreadsheet formula injection.
   */
  function escapeCsvCell(value) {
    let str = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  /**
   * Export a list of user records to CSV string.
   */
  function buildUsersCsv(users, categoryLabel = 'list') {
    const headers = [
      'id',
      'username',
      'full_name',
      'profile_url',
      'verified',
      'private',
      'whitelisted',
      'follows_you',
      'you_follow',
      'category'
    ];
    const rows = [headers.join(',')];
    for (const u of users || []) {
      rows.push(
        [
          u.id,
          u.username,
          u.fullName || '',
          `https://www.instagram.com/${u.username}/`,
          Boolean(u.isVerified),
          Boolean(u.isPrivate),
          Boolean(u.isWhitelisted),
          Boolean(u.followsYou),
          Boolean(u.youFollow),
          categoryLabel
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
    return rows.join('\r\n');
  }

  /**
   * Deterministic fallback monogram initials + accent hue for avatars that fail to load.
   */
  function getMonogramInfo(username) {
    const clean = String(username || 'IG').replace(/[^a-zA-Z0-9]/g, '');
    const initials = (clean.slice(0, 2) || 'IG').toUpperCase();
    let hash = 0;
    for (let i = 0; i < clean.length; i += 1) {
      hash = (hash * 31 + clean.charCodeAt(i)) % 360;
    }
    return {
      initials,
      hue: hash
    };
  }

  /**
   * Return YYYY-MM-DD local date key for daily unfollow cap tracking.
   */
  function getLocalDateKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  const exported = {
    normalizeUser,
    dedupeUsers,
    computeRelationshipSets,
    filterUsers,
    filterUnfollowTargets,
    parseInstagramJson,
    classifyInstagramError,
    computeJitterDelayMs,
    shouldTakeBatchCooldown,
    estimateQueueDurationSeconds,
    escapeCsvCell,
    buildUsersCsv,
    getMonogramInfo,
    getLocalDateKey
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    root.IGMLogic = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
