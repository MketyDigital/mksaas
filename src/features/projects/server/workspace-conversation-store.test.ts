/** @jest-environment node */
import { readFileSync } from 'node:fs';

import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createWorkspaceConversationStore } from './workspace-conversation-store';
import { runSavedWorkspaceTurn } from './workspace-saved-turn';

it('persists private ordered turns with scoped access, duplicate-safe admission and immutable finalization', async () => {
  const fixture = await enterprisePostgres();
  try {
    const { client, database } = fixture;
    const tenantId = crypto.randomUUID();
    const projectId = crypto.randomUUID();
    const otherProject = crypto.randomUUID();
    const otherTenant = crypto.randomUUID();
    const userId = 'fixture-owner';
    // Minimal parents, then exact additive production SQL, including FKs.
    await client.exec(`
      CREATE TABLE saas_template.users (id text PRIMARY KEY);
      CREATE TABLE saas_template.projects (tenant_id uuid NOT NULL, id uuid PRIMARY KEY, UNIQUE (tenant_id, id));
      INSERT INTO saas_template.users VALUES ('fixture-owner'), ('fixture-other');
      INSERT INTO saas_template.projects VALUES ('${tenantId}', '${projectId}'), ('${tenantId}', '${otherProject}'), ('${otherTenant}', '${crypto.randomUUID()}');
    `);
    await client.exec(readFileSync('src/shared/db/migrations/0067_workspace_conversations.sql', 'utf8'));
    await client.exec(readFileSync('src/shared/db/migrations/0068_workspace_turn_citations.sql', 'utf8'));
    await client.exec(readFileSync('src/shared/db/migrations/0069_workspace_turn_options.sql', 'utf8'));
    const scope = { tenantId, projectId, userId };
    const owner = createWorkspaceConversationStore(database, scope);
    const chat = await owner.create('Private conversation');
    const input = { operationKey: 'fixture-first', mode: 'chat', prompt: 'My private prompt' };
    const duplicate = await Promise.all([owner.begin(chat.id, input), owner.begin(chat.id, input)]);
    expect(duplicate.filter((result) => result?.created)).toHaveLength(1);
    expect(duplicate[0]?.turn.id).toBe(duplicate[1]?.turn.id);
    await expect(owner.begin(chat.id, { ...input, prompt: 'Different prompt' })).rejects.toThrow('operation conflict');
    await expect(owner.begin(chat.id, { ...input, operationKey: 'fixture-second' })).rejects.toThrow('still pending');
    for (const other of [
      { ...scope, userId: 'fixture-other' }, { ...scope, projectId: otherProject }, { ...scope, tenantId: otherTenant },
    ]) {
      const store = createWorkspaceConversationStore(database, other);
      expect(await store.list()).toEqual([]);
      expect(await store.read(chat.id)).toBeNull();
      expect(await store.begin(chat.id, input)).toBeNull();
      expect(await store.complete(chat.id, input.operationKey, 'Forged')).toBeNull();
      expect(await store.interrupt(chat.id, input.operationKey)).toBeNull();
    }
    await expect(createWorkspaceConversationStore(database, { ...scope, tenantId: otherTenant }).create('Invalid scope')).rejects.toThrow();
    const finished = await owner.complete(chat.id, input.operationKey, 'Final answer');
    expect(finished).toEqual(expect.objectContaining({ status: 'completed', ordinal: 1, answer: 'Final answer' }));
    expect(await owner.complete(chat.id, input.operationKey, 'Final answer')).toEqual(finished);
    await expect(owner.complete(chat.id, input.operationKey, 'Overwrite')).rejects.toThrow('already finalized');
    await expect(owner.interrupt(chat.id, input.operationKey)).rejects.toThrow('already finalized');
    const second = await owner.begin(chat.id, { ...input, operationKey: 'fixture-second' });
    expect(second?.turn.ordinal).toBe(2);
    expect(await owner.interrupt(chat.id, 'fixture-second')).toEqual(expect.objectContaining({ status: 'interrupted', answer: null }));
    await expect(owner.complete(chat.id, 'fixture-second', 'Late answer')).rejects.toThrow('already finalized');
    const reopened = await createWorkspaceConversationStore(database, scope).read(chat.id);
    expect(reopened?.turns.map(({ ordinal, status }) => [ordinal, status])).toEqual([[1, 'completed'], [2, 'interrupted']]);
    expect((await owner.read(chat.id, 2))?.turns).toHaveLength(1);
    expect((await owner.list()).map(({ id }) => id)).toEqual([chat.id]);
    const run = jest.fn(async () => ({ answer: 'Settled', citations: [{ url: 'https://example.org', title: 'Source' }] }));
    const request = { store: owner, conversationId: chat.id, operationKey: 'fixture-third', prompt: 'Third prompt',
      signal: new AbortController().signal, authorize: async () => {}, run };
    const result = await runSavedWorkspaceTurn(request);
    expect(result.citations).toEqual([{ url: 'https://example.org', title: 'Source' }]);
    expect(run).toHaveBeenCalledWith({ operationKey: expect.stringMatching(/^saved-/), messages: [
      { role: 'user', content: 'My private prompt' }, { role: 'assistant', content: 'Final answer' }, { role: 'user', content: 'Third prompt' },
    ] });
    expect(await runSavedWorkspaceTurn(request)).toEqual(result);
    expect(run).toHaveBeenCalledTimes(1);
    const failed = { ...request, operationKey: 'fixture-fourth', run: jest.fn(async () => { throw new Error('Runtime interrupted'); }) };
    await expect(runSavedWorkspaceTurn(failed)).rejects.toThrow('Runtime interrupted');
    await expect(runSavedWorkspaceTurn(failed)).rejects.toThrow('already recorded');
    expect(failed.run).toHaveBeenCalledTimes(1);
    const pending = await owner.begin(chat.id, { ...input, operationKey: 'fixture-stale', options: { nativeSearch: true, sources: [{ name: 'notes.txt', content: 'Reference' }] } });
    expect(pending?.turn.options.sources).toEqual([{ name: 'notes.txt', content: 'Reference' }]);
    await expect(owner.begin(chat.id, { ...input, operationKey: 'fixture-stale' })).rejects.toThrow('operation conflict');
    expect(await owner.recoverStale(chat.id)).toEqual({ recovered: 0 });
    await client.exec(`UPDATE saas_template.workspace_conversation_turns SET created_at = clock_timestamp() - interval '11 minutes' WHERE id = '${pending!.turn.id}'`);
    expect(await owner.recoverStale(chat.id)).toEqual({ recovered: 1 });
    expect(await owner.recoverStale(chat.id)).toEqual({ recovered: 0 });
    await expect(owner.complete(chat.id, 'fixture-stale', 'Late result')).rejects.toThrow('already finalized');
    await client.exec(`DELETE FROM saas_template.users WHERE id = 'fixture-owner'`);
    expect(await owner.read(chat.id)).toBeNull();
  } finally {
    await fixture.client.close();
  }
});
