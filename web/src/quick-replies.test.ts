import { expect, test } from 'vitest';
import { addReply, quickSettings, readQuickReplies, replyJson, withQuickSettings } from './quick-replies.ts';

test('older slots keep their triggers, menu links and IDs when edited alongside newer sets', () => {
    const old = {
        name: 'Sailing',
        AutoInputInject: true,
        quickReplySlots: [
            {
                label: 'Depart',
                mes: '/pass Dawn',
                autoExecute_beforeGeneration: true,
                contextMenu: [{ preset: 'Flags', chain: true }],
            },
        ],
    };
    const [set, flags] = readQuickReplies([
        old,
        { name: 'Unreadable', version: 2 },
        { version: 2, name: 'Flags', qrList: [{ id: 8, icon: 'fa-flag', extra: 7 }] },
    ]);
    expect(set).toMatchObject({
        version: 2,
        injectInput: true,
        qrList: [
            {
                id: 1,
                label: 'Depart',
                message: '/pass Dawn',
                executeBeforeGeneration: true,
                contextList: [{ set: 'Flags', isChained: true }],
            },
        ],
    });
    expect(addReply(set).id).toBe(3);
    expect(old).not.toHaveProperty('version');
    expect(flags.qrList[0].extra).toBe(7);
    expect(replyJson(flags.qrList[0])).not.toContain('extra');

    const saved = { extension_settings: { quickReply: { quickReplyEnabled: true, selectedPreset: 'Sailing' } } };
    expect(quickSettings(saved)).toMatchObject({
        isEnabled: true,
        config: { setList: [{ set: 'Sailing', isVisible: true }] },
    });
    expect(withQuickSettings(saved, quickSettings(saved))).toMatchObject(saved);
});
