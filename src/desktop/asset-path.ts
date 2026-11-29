import { isAbsolute, relative, resolve, sep } from 'node:path';

export function resolveAssetPath(root: string, requestUrl: string): string | null {
  try {
    const url = new URL(requestUrl);
    if (url.protocol !== 'stockroom:' || url.hostname !== 'app' || url.port || url.username || url.password) return null;
    const pathname = decodeURIComponent(url.pathname);
    if (!pathname.startsWith('/') || pathname.includes('\\') || pathname.includes('\0')) return null;
    const rootPath = resolve(root);
    const target = resolve(rootPath, `.${pathname === '/' ? '/index.html' : pathname}`);
    const relativePath = relative(rootPath, target);
    if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) return null;
    return target;
  } catch {
    return null;
  }
}