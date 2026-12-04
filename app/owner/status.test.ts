import { describe, expect, it } from 'vitest';
import type { Counter } from './api.js';
import { counterProblem } from './status.js';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const counter = (over: Partial<Counter>): Counter => ({
  deviceId: 'd1', branchId: 'branch-a', enrolledAt: '2026-12-01T00:00:00Z', lastSeenAt: '2026-12-05T11:50:00Z',
  lastSequence: 4, paused: false, revoked: false, openIssues: 0, appVersion: '0.1.2', ...over,
});

describe('counterProblem', () => {
  it('is quiet when the branch counter was heard from recently', () => {
    expect(counterProblem([counter({})], 'branch-a', 'Branch A', NOW)).toBeNull();
  });
  it('flags a branch with no active counter, ignoring revoked ones', () => {
    expect(counterProblem([counter({ revoked: true })], 'branch-a', 'Branch A', NOW)).toBe('Branch A: no counter connected');
    expect(counterProblem([counter({})], 'branch-b', 'Branch B', NOW)).toBe('Branch B: no counter connected');
  });
  it('flags a paused counter', () => {
    expect(counterProblem([counter({ paused: true })], 'branch-a', 'Branch A', NOW)).toMatch(/paused/);
  });
  it('flags a counter silent for over two hours, or never seen', () => {
    expect(counterProblem([counter({ lastSeenAt: '2026-12-05T09:59:00Z' })], 'branch-a', 'Branch A', NOW)).toMatch(/over 2 hours/);
    expect(counterProblem([counter({ lastSeenAt: '2026-12-05T10:01:00Z' })], 'branch-a', 'Branch A', NOW)).toBeNull();
    expect(counterProblem([counter({ lastSeenAt: null })], 'branch-a', 'Branch A', NOW)).toBe('Branch A: counter has not synced yet');
  });
});
