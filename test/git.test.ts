import test from 'node:test';
import assert from 'node:assert/strict';
import { compareGitState, parseGitState } from '../src/ssh/git.ts';

test('parseGitState extracts head, branch, and dirty flag', () => {
  const state = parseGitState('head=abcdef1234567890\nbranch=main\ndirty=yes\n');
  assert.deepEqual(state, { head: 'abcdef1234567890', branch: 'main', dirty: true });
  assert.equal(parseGitState(''), null);
});

test('compareGitState detects matching and drifted repositories', () => {
  const clean = { head: '1111111122222222', branch: 'main', dirty: false };
  assert.equal(compareGitState(clean, clean).inSync, true);

  const drifted = compareGitState(clean, {
    head: '3333333344444444',
    branch: 'feat/x',
    dirty: true,
  });
  assert.equal(drifted.inSync, false);
  assert.equal(drifted.reasons.length, 3);
  assert.match(drifted.reasons[0], /HEAD differs/);
  assert.match(drifted.reasons[1], /branch differs/);
  assert.match(drifted.reasons[2], /remote working tree/);
});
