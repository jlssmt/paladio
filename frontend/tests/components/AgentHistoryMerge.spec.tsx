import { test, expect } from '@playwright/experimental-ct-react';
import { mergeServerHistory } from '../../src/components/trip-agent/useTripAgent';
import type {
  AgentChatMessage,
  AgentHistoryMessage,
} from '../../src/components/trip-agent/types/agent';

test.describe('mergeServerHistory', () => {
  const serverHistory: AgentHistoryMessage[] = [
    { role: 'user', content: 'Hola', timestamp: 111 },
    { role: 'assistant', content: 'Buenas', timestamp: 112 },
  ];

  test('keeps richer local UI when the last message matches the server', () => {
    const local: AgentChatMessage[] = [
      { id: 'u1', role: 'user', content: 'Hola', timestamp: 111000 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Buenas',
        timestamp: 112000,
        proposal: {
          proposal_id: 'p1',
          tool: 'add_stop',
          summary: 'Add a stop',
          expires_in_seconds: 600,
          created_at: 112000,
        },
      },
    ];

    expect(mergeServerHistory(local, serverHistory)).toBe(local);
  });

  test('replaces stale local chat with plain server messages', () => {
    const local: AgentChatMessage[] = [
      { id: 'old', role: 'user', content: 'Something else', timestamp: 1 },
    ];

    expect(mergeServerHistory(local, serverHistory)).toEqual([
      { id: 'hist_111_0', role: 'user', content: 'Hola', timestamp: 111000 },
      { id: 'hist_112_1', role: 'assistant', content: 'Buenas', timestamp: 112000 },
    ]);
  });

  test('empty server history clears the chat', () => {
    const local: AgentChatMessage[] = [
      { id: 'old', role: 'user', content: 'Something else', timestamp: 1 },
    ];

    expect(mergeServerHistory(local, [])).toEqual([]);
  });
});
