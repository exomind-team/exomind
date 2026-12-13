import type { BetaPeerExchange, BetaSyncAttempt } from './peers-client';

// Wire-compatible future codes can be shown locally, but a code-shaped string
// from an exception is not by itself safe to export.
const PEER_DIAGNOSTIC_CODES = new Set([
  'alias_unavailable', 'cancelled', 'connection_lost', 'data_conflict', 'identity_mismatch',
  'invalid_address', 'invalid_peer_response', 'invalid_request', 'join_confirmation_lost', 'join_timeout',
  'loopback_not_shareable', 'member_generation_stale', 'member_missing', 'member_not_ready',
  'member_pin_mismatch', 'member_revoked', 'membership_conflict', 'membership_denied',
  'membership_storage_unavailable', 'network_recovery_required', 'no_listener', 'not_shareable',
  'operation_failed', 'origin_epoch_changed', 'peer_busy', 'peer_network_disabled', 'peer_remote_unavailable',
  'peer_reset_required', 'peer_route_missing', 'peer_timeout', 'pin_mismatch', 'probe_budget_exhausted',
  'protocol_mismatch', 'stopped', 'storage_error', 'sync_failed', 'sync_storage_unavailable',
  'timeout', 'tls_handshake_failed', 'unreachable',
]);

export function diagnosticErrorCode(value: unknown): string | null {
  const code = typeof value === 'string' ? value
    : value && typeof value === 'object' && 'code' in value ? value.code : null;
  return typeof code === 'string' && PEER_DIAGNOSTIC_CODES.has(code) ? code : null;
}

export function redactedSyncAttempt(attempt: BetaSyncAttempt | null | undefined) {
  if (!attempt) return null;
  return {
    started_at_ms: attempt.started_at_ms,
    finished_at_ms: attempt.finished_at_ms,
    manual: attempt.manual,
    outcome: attempt.outcome,
    error_code: diagnosticErrorCode(attempt.error_code),
    current_stage: attempt.current_stage,
    endpoints: attempt.endpoints.map(({ stage, authenticated, outcome, elapsed_ms, error_code }) => ({
      stage, authenticated, outcome, elapsed_ms, error_code: diagnosticErrorCode(error_code),
    })),
  };
}

export function redactedExchange(exchange: BetaPeerExchange | null | undefined) {
  if (!exchange) return null;
  const { observed_at_ms, sent_facts, received_facts, events_complete, local_projection_complete,
    peer_projection_complete, local_missing_originals, peer_missing_originals } = exchange;
  return { observed_at_ms, sent_facts, received_facts, events_complete, local_projection_complete,
    declined_incoming_count: exchange.declined_incoming?.length,
    declined_outgoing_count: exchange.declined_outgoing?.length,
    peer_projection_complete, local_missing_originals, peer_missing_originals };
}
