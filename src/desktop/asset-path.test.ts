import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveAssetPath } from './asset-path.js';

const root = resolve('desktop-test-assets');

describe('desktop asset path', () => {
  it('resolves only assets inside the application origin and asset directory', () => {
    expect(resolveAssetPath(root, 'stockroom://app/')).toBe(resolve(root, 'index.html'));
    expect(resolveAssetPath(root, 'stockroom://app/assets/main.js')).toBe(resolve(root, 'assets/main.js'));
  });

  it.each([
    'https://app/index.html',
    'stockroom://other/index.html',
    'stockroom://app:123/index.html',
    'stockroom://app/%2f..%2fsecret',
    'stockroom://app/%5c..%5csecret',
    'stockroom://app/%00secret',
    'not a url',
  ])('rejects unsafe asset request %s', request => {
    expect(resolveAssetPath(root, request)).toBeNull();
  });
});