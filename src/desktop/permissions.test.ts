import { describe, expect, it } from 'vitest';
import { allowsMicrophone } from './permissions.js';

describe('desktop permissions', () => {
  it('grants only the microphone, only to the preview window and the local demo origin', () => {
    expect(allowsMicrophone('media', 'http://127.0.0.1:5174/', ['audio'])).toBe(true);
    expect(allowsMicrophone('media', 'http://localhost:5174', ['audio'])).toBe(true);
    expect(allowsMicrophone('media', 'http://127.0.0.1:5174/', ['audio', 'video'])).toBe(false);
    expect(allowsMicrophone('media', 'http://127.0.0.1:5174/', ['video'])).toBe(false);
    expect(allowsMicrophone('media', 'http://127.0.0.1:5174/', [])).toBe(false);
    expect(allowsMicrophone('media', 'https://example.com/', ['audio'])).toBe(false);
    expect(allowsMicrophone('media', 'http://127.0.0.1.example.com/', ['audio'])).toBe(false);
    expect(allowsMicrophone('media', 'stockroom://app/', ['audio'])).toBe(true);
    expect(allowsMicrophone('media', 'stockroom://app/', ['video'])).toBe(false);
    expect(allowsMicrophone('media', 'stockroom://other/', ['audio'])).toBe(false);
    expect(allowsMicrophone('geolocation', 'http://127.0.0.1:5174/', ['audio'])).toBe(false);
    expect(allowsMicrophone('media', 'not a url', ['audio'])).toBe(false);
  });
});
