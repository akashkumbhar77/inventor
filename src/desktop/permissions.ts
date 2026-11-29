/**
 * The only permission the app grants: the microphone (never the camera) for the preview
 * window (stockroom://app) and the local demo pages served on this computer, so the owner can ask the assistant by voice. Everything
 * else, and every other origin, stays denied.
 */
export function allowsMicrophone(permission: string, origin: string, mediaTypes: readonly string[] = []): boolean {
  if (permission !== 'media' || !mediaTypes.length || mediaTypes.some(type => type !== 'audio')) return false;
  try {
    const url = new URL(origin);
    if (url.protocol === 'stockroom:') return url.host === 'app';
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  } catch {
    return false;
  }
}
