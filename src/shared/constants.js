(function (root) {
  'use strict';

  const STORAGE_KEYS = {
    ACCOUNTS_DATA: 'igm_accounts_data_v1',
    ACTIVE_USER_ID: 'igm_active_user_id_v1',
    SETTINGS: 'igm_settings_v1',
    WHITELIST: 'igm_whitelist_v1',
    ACTION_LOG: 'igm_action_log_v1',
    DAILY_STATS: 'igm_daily_stats_v1',
    JOB_STATE: 'igm_job_state_v1'
  };

  const SAFETY_PRESETS = {
    ultra_safe: {
      id: 'ultra_safe',
      label: 'Ultra Safe',
      description: '8–14s between unfollows, 60s break every 10 actions',
      minDelayMs: 8000,
      maxDelayMs: 14000,
      batchSize: 10,
      batchCooldownMs: 60000,
      dailyLimit: 50
    },
    balanced: {
      id: 'balanced',
      label: 'Balanced (Recommended)',
      description: '5–9s between unfollows, 45s break every 15 actions',
      minDelayMs: 5000,
      maxDelayMs: 9000,
      batchSize: 15,
      batchCooldownMs: 45000,
      dailyLimit: 75
    },
    fast_caution: {
      id: 'fast_caution',
      label: 'Brisk (Use Carefully)',
      description: '3–6s between unfollows, 35s break every 20 actions',
      minDelayMs: 3000,
      maxDelayMs: 6000,
      batchSize: 20,
      batchCooldownMs: 35000,
      dailyLimit: 100
    }
  };

  const DEFAULT_SETTINGS = {
    preset: 'balanced',
    minDelayMs: SAFETY_PRESETS.balanced.minDelayMs,
    maxDelayMs: SAFETY_PRESETS.balanced.maxDelayMs,
    batchSize: SAFETY_PRESETS.balanced.batchSize,
    batchCooldownMs: SAFETY_PRESETS.balanced.batchCooldownMs,
    dailyLimit: SAFETY_PRESETS.balanced.dailyLimit,
    scanPageDelayMinMs: 900,
    scanPageDelayMaxMs: 1700,
    skipVerifiedOnSelectAll: true,
    showFloatingButton: true
  };

  const MSG = {
    BRIDGE_REQUEST: 'IGM_BRIDGE_REQUEST',
    BRIDGE_RESPONSE: 'IGM_BRIDGE_RESPONSE',

    GET_STATUS: 'IGM_GET_STATUS',
    START_SCAN: 'IGM_START_SCAN',
    STOP_SCAN: 'IGM_STOP_SCAN',
    START_UNFOLLOW_QUEUE: 'IGM_START_UNFOLLOW_QUEUE',
    PAUSE_QUEUE: 'IGM_PAUSE_QUEUE',
    RESUME_QUEUE: 'IGM_RESUME_QUEUE',
    STOP_QUEUE: 'IGM_STOP_QUEUE',
    DISMISS_JOB: 'IGM_DISMISS_JOB',
    FOLLOW_USER: 'IGM_FOLLOW_USER',
    UNFOLLOW_SINGLE: 'IGM_UNFOLLOW_SINGLE',
    EXEC_UNFOLLOW_STEP: 'IGM_EXEC_UNFOLLOW_STEP',
    OPEN_DASHBOARD: 'IGM_OPEN_DASHBOARD',
    OPEN_INSTAGRAM: 'IGM_OPEN_INSTAGRAM',
    PING_CONTENT: 'IGM_PING_CONTENT',
    STATE_UPDATED: 'IGM_STATE_UPDATED',
    SETTINGS_UPDATED: 'IGM_SETTINGS_UPDATED'
  };

  const JOB_STATUS = {
    IDLE: 'idle',
    SCANNING: 'scanning',
    RUNNING_QUEUE: 'running_queue',
    PAUSED_QUEUE: 'paused_queue',
    COOLDOWN: 'cooldown',
    ERROR_STOPPED: 'error_stopped',
    COMPLETED: 'completed'
  };

  const exported = {
    STORAGE_KEYS,
    SAFETY_PRESETS,
    DEFAULT_SETTINGS,
    MSG,
    JOB_STATUS
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    root.IGMConstants = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
