import { expect, test } from 'vitest';
import { mergeBackup } from './tag-backup.ts';
import { libraryTags, tagChanges } from './tags.ts';

test('clearing a filter after a failed save also clears the legacy filter on retry', () => {
    const saved = { tags: [{ id: 'a', name: 'Crew' }], tag_map: { 'Mira.png': ['a'] } };
    const source = libraryTags(saved, [{ avatar: 'Mira.png' }]);
    if (!source) throw new Error('Expected valid tags');
    const draft = structuredClone(source.data);
    const first = tagChanges(source, draft, { a: 1 });
    expect(first.tags[0].filter_state).toBe('SELECTED');
    expect(first.accountStorage?.CharacterList_tag_a).toBe('SELECTED');
    const retry = tagChanges(source, draft, { a: 0 });
    expect(retry.tags).toEqual(saved.tags);
    expect(retry.accountStorage).toBeUndefined();
});

test('restoring tag colors preserves local lorebook IDs and merges character and group assignments once', () => {
    const local = {
        tags: [{ id: 'local', name: 'Café', custom: true }],
        tag_map: { 'Mira.png': ['local'], '42': ['older'] },
    };
    const backup = {
        tags: [{ id: 'other', name: 'CAFE', color: '#123456', filter_state: 'EXCLUDED' }],
        tag_map: { 'Mira.png': ['other'], '42': ['other', 'missing'], 'Vela.png': ['other'] },
    };
    expect(mergeBackup(local, backup, true)).toEqual({
        tags: [{ id: 'local', name: 'CAFE', color: '#123456', custom: true }],
        tag_map: { 'Mira.png': ['local'], '42': ['older', 'local', 'missing'], 'Vela.png': ['local'] },
    });
});
