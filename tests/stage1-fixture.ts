export function testCertificate(file_id: string, duration_sec = 10) {
  return {
    file_id, duration_sec, verified_complete: true, covered_ratio: 1, max_internal_gap_sec: 0,
    window_audits: [{
      window_start_sec: 0, window_end_sec: duration_sec, gate_a_passed: true,
      gate_b_passed: true, overall_passed: true,
      canary_results: [{ passed: true, timestamp_sec: duration_sec / 2, match_probability: 0.95 }],
    }],
  };
}
