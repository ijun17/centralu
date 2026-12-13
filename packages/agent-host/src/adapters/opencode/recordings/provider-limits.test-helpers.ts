export const COPILOT_USER_RECORDED = JSON.stringify({
  copilot_plan: 'individual',
  token_based_billing: true,
  quota_reset_date: '2026-12-01',
  quota_reset_date_utc: '2026-12-01T00:00:00.000Z',
  quota_snapshots: {
    chat: { overage_count: 0, overage_permitted: false, percent_remaining: 100.0, quota_id: 'chat', quota_remaining: 0.0, unlimited: true, timestamp_utc: '2026-11-22T11:30:15.780Z', has_quota: true, quota_reset_at: 0, token_based_billing: true, credits_used: 0, overage_entitlement: 0, remaining: 0, entitlement: 0 },
    completions: { overage_count: 0, overage_permitted: false, percent_remaining: 100.0, quota_id: 'completions', quota_remaining: 0.0, unlimited: true, timestamp_utc: '2026-11-22T11:30:15.780Z', has_quota: true, quota_reset_at: 0, token_based_billing: true, credits_used: 0, overage_entitlement: 0, remaining: 0, entitlement: 0 },
    premium_interactions: { overage_count: 0, overage_permitted: false, percent_remaining: 100.0, quota_id: 'premium_interactions', quota_remaining: 200.0, unlimited: false, timestamp_utc: '2026-11-22T11:30:15.780Z', has_quota: true, quota_reset_at: 0, token_based_billing: true, credits_used: 0, overage_entitlement: 0, remaining: 200, entitlement: 200 },
  },
})

export const COPILOT_USER_DRIFT_PRINTED =
  '{"id":"<number>","login":"<string>","access_type_sku":"<string>","analytics_tracking_id":"<string>","assigned_date":"<string>","can_signup_for_limited":"<boolean>","chat_enabled":"<boolean>","cli_enabled":"<boolean>","copilotignore_enabled":"<boolean>","copilot_plan":"individual","editor_preview_features_enabled":"<boolean>","is_mcp_enabled":"<boolean>","is_staff":"<boolean>","enterprise_list":"<array(0)>","organization_login_list":"<array(0)>","organization_list":"<array(0)>","restricted_telemetry":"<boolean>","cli_remote_control_enabled":"<boolean>","copilot_app_enabled":"<boolean>","copilot_app_office_plugins_enabled":"<boolean>","cloud_sessions_enabled":"<boolean>","cloud_session_storage_enabled":"<boolean>","endpoints":{"api":"<string>","<key>":"<string>","proxy":"<string>","telemetry":"<string>","exp":"<string>"},"can_upgrade_plan":"<boolean>","enterprise_usage_telemetry":"<boolean>","te":"<boolean>","quota_reset_date":"<string>","quota_snapshots":{"chat":{"overage_count":"<number>","overage_permitted":"<boolean>","percent_remaining":100,"quota_id":"<string>","quota_remaining":"<number>","unlimited":true,"timestamp_utc":"<string>","has_quota":"<boolean>","quota_reset_at":"<number>","token_based_billing":"<boolean>","credits_used":"<number>","overage_entitlement":"<number>","remaining":"<number>","entitlement":"<number>"},"completions":{"overage_count":"<number>","overage_permitted":"<boolean>","percent_remaining":100,"quota_id":"<string>","quota_remaining":"<number>","unlimited":true,"timestamp_utc":"<string>","has_quota":"<boolean>","quota_reset_at":"<number>","token_based_billing":"<boolean>","credits_used":"<number>","overage_entitlement":"<number>","remaining":"<number>","entitlement":"<number>"},"premium_interactions":{"overage_count":"<number>","overage_permitted":"<boolean>","percent_remaining":100,"quota_id":"<string>","quota_remaining":"<number>","unlimited":false,"timestamp_utc":"<string>","has_quota":"<boolean>","quota_reset_at":"<number>","token_based_billing":"<boolean>","credits_used":"<number>","overage_entitlement":"<number>","remaining":"<number>","entitlement":"<number>"}},"quota_reset_date_utc":"2026-12-01T00:00:00.000Z","token_based_billing":"<boolean>"}'

export const WHAM_EXPIRED_RECORDED = JSON.stringify({
  error: { message: 'Could not find the appropriate key in your authentication token. Please try signing in again.', type: 'invalid_request_error', code: 'invalid_jwt', param: null },
  status: 401,
})
