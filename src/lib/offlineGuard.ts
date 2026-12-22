import ENV from './envConfig';

/**
 * Whether a change should be kept in this browser instead of being sent to the server.
 *
 * Only a build with sync switched off works that way. When sync is on but the server could not be
 * reached, a local save would report success and then be wiped by the next successful load, so the
 * change is refused instead.
 */
export function savesLocally(
  backendConnected: boolean,
  syncEnabled: boolean = ENV.enableBackendSync
): boolean {
  if (backendConnected) return false;
  if (!syncEnabled) return true;
  throw new Error('Not connected to the SLW server, so nothing was saved. Press Retry at the top, then save again.');
}
