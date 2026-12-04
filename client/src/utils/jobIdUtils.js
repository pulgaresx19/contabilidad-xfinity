/**
 * Strips internal resend suffixes (e.g. "-RN1", "-RC2") from a job_id
 * so external reports (WhatsApp, shared files) always show the official Work Order #.
 */
export function cleanJobId(jobId) {
  return String(jobId || '').trim().replace(/-R[CN]\d+$/i, '');
}
