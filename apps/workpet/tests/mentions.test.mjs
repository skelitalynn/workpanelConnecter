import assert from 'node:assert/strict';
import { createMentionComposer } from '../ui/mentions.js';

const composer = createMentionComposer({
  members: [
    { id: 'member-alice', displayName: 'Alice', kind: 'user', active: true },
    { id: 'member-reviewer', displayName: 'Reviewer', kind: 'user', active: true },
    { id: 'agent-reviewer', displayName: 'Reviewer', kind: 'agent', active: true },
    { id: 'agent-coder', displayName: 'Coder', kind: 'agent', active: true },
    { id: 'agent-disabled', displayName: 'Disabled', kind: 'agent', active: false },
  ],
});

composer.update('请 @rev', 6);
assert.deepEqual(
  composer.candidates().map((candidate) => [candidate.id, candidate.kind]),
  [
    ['member-reviewer', 'user'],
    ['agent-reviewer', 'agent'],
  ]
);
composer.moveActive(1);
assert.equal(composer.activeCandidate().id, 'agent-reviewer');
let snapshot = composer.chooseActive();
assert.equal(snapshot.text, '请 @Reviewer ');
assert.deepEqual(snapshot.mentionMemberIds, ['agent-reviewer']);

composer.update(`${snapshot.text}和 @cod`, snapshot.text.length + 6);
assert.deepEqual(composer.candidates().map((candidate) => candidate.id), ['agent-coder']);
snapshot = composer.chooseActive();
assert.deepEqual(snapshot.mentionMemberIds, ['agent-reviewer', 'agent-coder']);
assert.deepEqual(composer.serialize(), {
  content: '请 @Reviewer 和 @Coder ',
  mentionMemberIds: ['agent-reviewer', 'agent-coder'],
});

snapshot = composer.removeMention('agent-reviewer');
assert.equal(snapshot.text, '请 和 @Coder ');
assert.deepEqual(snapshot.mentionMemberIds, ['agent-coder']);

composer.update('@dis', 4);
assert.deepEqual(composer.candidates(), []);

console.log('WORKPET_MENTIONS_OK');
