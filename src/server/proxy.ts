import type { IncomingMessage } from 'node:http';
import type { TLSSocket } from 'node:tls';

/**
 * Where a request really came from. Behind a hosting proxy (Railway: TLS ends at its edge, which sets
 * `X-Forwarded-Proto: https` and `X-Real-IP`) the socket shows plain HTTP from the proxy, so the server reads those
 * headers instead, but only when told it runs behind one (`TRUST_PROXY=1`). Otherwise anyone could send the headers
 * and claim HTTPS. Without that setting nothing changes: the socket decides, as before.
 */
export interface RequestOrigin {
  /** The scheme the browser or counter used. */
  scheme: 'https' | 'http';
  /** The client's address, for rate limits and logs. */
  address: string;
  /** True only for a direct connection from this computer (never through a proxy). */
  local: boolean;
}

const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const header = (request: IncomingMessage, name: string) => {
  const value = request.headers[name];
  return (Array.isArray(value) ? value[0] : value)?.split(',')[0]?.trim() || undefined;
};

export function requestOrigin(request: IncomingMessage, trustProxy: boolean): RequestOrigin {
  const socketAddress = request.socket.remoteAddress ?? 'unknown';
  if (trustProxy) {
    return {
      scheme: header(request, 'x-forwarded-proto') === 'https' ? 'https' : 'http',
      address: header(request, 'x-real-ip') ?? socketAddress,
      local: false,
    };
  }
  return { scheme: (request.socket as TLSSocket).encrypted === true ? 'https' : 'http', address: socketAddress, local: LOOPBACK.includes(socketAddress) };
}

/** `TRUST_PROXY=1` (or `true`): the server is reachable only through a TLS-terminating proxy such as Railway's edge. */
export const trustProxyFromEnv = (value: string | undefined) => value === '1' || value === 'true';
