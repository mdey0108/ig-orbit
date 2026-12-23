const test = require('node:test');
const assert = require('node:assert/strict');

const constants = require('../src/shared/constants.js');
const {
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
} = require('../src/shared/logic.js');

test('normalizeUser handles pk/id variants and rejects invalid objects', () => {
  assert.equal(normalizeUser(null), null);
  assert.equal(normalizeUser({ pk: 123 }), null);

  const normalized = normalizeUser({
    pk: 987654321,
    username: 'mahesh.dev',
    full_name: 'Mahesh',
    profile_pic_url: 'https://example.com/pic.jpg',
    is_verified: true,
    is_private: false
  });

  assert.deepEqual(normalized, {
    id: '987654321',
    username: 'mahesh.dev',
    fullName: 'Mahesh',
    profilePicUrl: 'https://example.com/pic.jpg',
    isVerified: true,
    isPrivate: false
  });
});

test('dedupeUsers removes duplicate IDs while preserving order', () => {
  const result = dedupeUsers([
    { pk: '1', username: 'alice' },
    { pk: '2', username: 'bob' },
    { pk: '1', username: 'alice_dup' }
  ]);
  assert.equal(result.length, 2);
  assert.equal(result[0].username, 'alice');
  assert.equal(result[1].username, 'bob');
});

test('computeRelationshipSets computes notFollowingBack, mutuals, fans, and whitelist', () => {
  const followers = [
    { pk: '1', username: 'mutual_friend', full_name: 'Mutual' },
    { pk: '3', username: 'fan_account', full_name: 'Fan' }
  ];
  const following = [
    { pk: '1', username: 'mutual_friend', full_name: 'Mutual' },
    { pk: '2', username: 'ghost_celeb', full_name: 'Celebrity', is_verified: true },
    { pk: '4', username: 'best_friend_no_followback', full_name: 'Bestie' }
  ];

  const rel = computeRelationshipSets(followers, following, ['4']);

  assert.deepEqual(rel.stats, {
    followersCount: 2,
    followingCount: 3,
    notFollowingBackCount: 2,
    mutualsCount: 1,
    fansCount: 1,
    whitelistedCount: 1
  });

  assert.deepEqual(
    rel.notFollowingBack.map((u) => u.username),
    ['ghost_celeb', 'best_friend_no_followback']
  );
  assert.equal(rel.notFollowingBack[1].isWhitelisted, true);
  assert.deepEqual(rel.mutuals.map((u) => u.username), ['mutual_friend']);
  assert.deepEqual(rel.fans.map((u) => u.username), ['fan_account']);
  assert.deepEqual(rel.whitelistedUsers.map((u) => u.username), ['best_friend_no_followback']);
});

test('filterUsers filters by search query, toggles, and sorts correctly', () => {
  const users = [
    { id: '1', username: 'zara', fullName: 'Zara Khan', isWhitelisted: false, isVerified: true, isPrivate: false },
    { id: '2', username: 'aman', fullName: 'Aman Sharma', isWhitelisted: true, isVerified: false, isPrivate: true },
    { id: '3', username: 'rohit', fullName: 'Rohit Verma', isWhitelisted: false, isVerified: false, isPrivate: false }
  ];

  assert.deepEqual(
    filterUsers(users, { query: '@ro' }).map((u) => u.id),
    ['3']
  );
  assert.deepEqual(
    filterUsers(users, { hideWhitelisted: true, hideVerified: true }).map((u) => u.id),
    ['3']
  );
  assert.deepEqual(
    filterUsers(users, { sortBy: 'username_asc' }).map((u) => u.username),
    ['aman', 'rohit', 'zara']
  );
});

test('filterUnfollowTargets blocks whitelisted and optionally verified users', () => {
  const userMap = new Map([
    ['1', { id: '1', username: 'friend', isVerified: false }],
    ['2', { id: '2', username: 'celeb', isVerified: true }],
    ['3', { id: '3', username: 'random', isVerified: false }]
  ]);

  const res = filterUnfollowTargets(['1', '2', '3', '3'], ['1'], true, userMap);
  assert.deepEqual(res.accepted, ['3']);
  assert.deepEqual(res.skipped, [
    { id: '1', reason: 'whitelisted' },
    { id: '2', reason: 'verified_protected' }
  ]);
});

test('parseInstagramJson strips Meta hijack prefixes and handles NDJSON', () => {
  assert.deepEqual(
    parseInstagramJson('for (;;);{"status":"ok","friendship_status":{"following":false}}'),
    { status: 'ok', friendship_status: { following: false } }
  );
  assert.deepEqual(
    parseInstagramJson('while(1);{"data":{"ok":true}}'),
    { data: { ok: true } }
  );
  assert.deepEqual(
    parseInstagramJson('for (;;);{"meta":1}\n{"data":{"xdt_destroy_friendship":{"following":false}}}'),
    { data: { xdt_destroy_friendship: { following: false } } }
  );
  assert.equal(parseInstagramJson('<!DOCTYPE html><html></html>'), null);
});

test('classifyInstagramError identifies rate limits, checkpoints, login expiry, and HTTP 200 HTML', () => {
  const rate = classifyInstagramError(429, { message: 'Please wait' });
  assert.equal(rate.code, 'RATE_LIMITED');
  assert.equal(rate.fatal, true);

  const feedback = classifyInstagramError(400, { feedback_required: true });
  assert.equal(feedback.code, 'RATE_LIMITED');
  assert.equal(feedback.fatal, true);

  const challenge = classifyInstagramError(400, { challenge: { url: '/challenge/' } });
  assert.equal(challenge.code, 'CHALLENGE_REQUIRED');
  assert.equal(challenge.fatal, true);

  const login = classifyInstagramError(401, { message: 'login_required' });
  assert.equal(login.code, 'LOGIN_REQUIRED');
  assert.equal(login.fatal, true);

  const html200 = classifyInstagramError(200, null, '<!DOCTYPE html><html>Login</html>');
  assert.equal(html200.code, 'HTML_RESPONSE');
  assert.equal(html200.fatal, true);

  const unparsed200 = classifyInstagramError(200, null, 'weird payload');
  assert.equal(unparsed200.code, 'UNEXPECTED_HTTP_200');
  assert.match(unparsed200.message, /weird payload/);

  const missing = classifyInstagramError(404, {});
  assert.equal(missing.code, 'NOT_FOUND');
  assert.equal(missing.fatal, false);
});

test('pacing and cooldown helpers compute expected timing', () => {
  assert.equal(computeJitterDelayMs(5000, 9000, () => 0), 5000);
  assert.equal(computeJitterDelayMs(5000, 9000, () => 1), 9000);
  assert.equal(shouldTakeBatchCooldown(15, 15, 5), true);
  assert.equal(shouldTakeBatchCooldown(15, 15, 0), false);
  assert.equal(shouldTakeBatchCooldown(14, 15, 5), false);

  const eta = estimateQueueDurationSeconds(20, constants.SAFETY_PRESETS.balanced);
  // 20 * 7s + 1 * 45s = 185s
  assert.equal(eta, 185);
});

test('CSV export neutralizes formula injection and quotes commas cleanly', () => {
  assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell('Hello, "World"'), '"Hello, ""World"""');

  const csv = buildUsersCsv(
    [
      {
        id: '10',
        username: 'mahesh',
        fullName: '=evil',
        isVerified: false,
        isPrivate: true,
        isWhitelisted: false,
        followsYou: false,
        youFollow: true
      }
    ],
    'notFollowingBack'
  );

  const lines = csv.split('\r\n');
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^10,mahesh,'=evil,https:\/\/www\.instagram\.com\/mahesh\//);
});

test('getMonogramInfo and getLocalDateKey return deterministic outputs', () => {
  const m = getMonogramInfo('mahesh_dev');
  assert.equal(m.initials, 'MA');
  assert.equal(typeof m.hue, 'number');

  const dateKey = getLocalDateKey(new Date(2026, 11, 23, 8, 5, 0));
  assert.equal(dateKey, '2026-12-23');
});
