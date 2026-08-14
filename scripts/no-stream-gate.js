#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createWorkPanelUserAdapter } from '../src/relay/workpanelUserAdapter.js';

const identity = {
  environmentId: '8080',
  upstreamToken: 'fixture-upstream-token',
  wpUserId: 'user-alice',
};

const adapter = createWorkPanelUserAdapter({
  environments: { '8080': { baseUrl: 'https://fixture.invalid' } },
  eventSource: {
    syncEvents() {
      return {
        nextCursor: 'cursor-2',
        events: [
          { type: 'token', runId: 'run-1', token: 'secret fragment' },
          { type: 'message.delta', runId: 'run-1', delta: 'partial answer' },
          {
            type: 'agent.run',
            run: { id: 'run-1', status: 'running', chunk: 'partial answer' },
          },
          {
            type: 'agent.run',
            run: { id: 'run-2', status: 'completed', token: 'must disappear' },
          },
          {
            type: 'message.created',
            message: {
              id: 'message-final-1',
              groupId: 'group-alpha',
              senderMemberId: 'agent-reviewer',
              content: 'Final answer only',
              createdAt: '2026-08-15T00:00:00.000Z',
              delta: 'must disappear',
            },
          },
        ],
      };
    },
  },
});

const result = await adapter.syncEvents(identity, 'cursor-1', 50);
assert.equal(result.nextCursor, 'cursor-2');
assert.deepEqual(result.events, [
  { type: 'agent.run', run: { id: 'run-1', status: 'processing', error: null } },
  { type: 'agent.run', run: { id: 'run-2', status: 'completed', error: null } },
  {
    type: 'message.created',
    message: {
      id: 'message-final-1',
      groupId: 'group-alpha',
      senderMemberId: 'agent-reviewer',
      content: 'Final answer only',
      createdAt: '2026-08-15T00:00:00.000Z',
    },
  },
]);
assert.equal(JSON.stringify(result).includes('partial answer'), false);
assert.equal(JSON.stringify(result).includes('secret fragment'), false);

console.log('PERSONAL_NO_STREAM_OK');
