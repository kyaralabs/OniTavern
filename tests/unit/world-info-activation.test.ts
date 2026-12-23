import { expect, test } from 'vitest';
import {
    activateWorldInfo,
    type ScanContext,
    type ScanPass,
    type ScanSettings,
    type WIGlobalScanData,
} from '../../shared/engine/world-info-activation.js';
import {
    loadWorldInfoEntries,
    type BookLinks,
    type ScanEntry,
    type WorldInfoEntry,
} from '../../shared/engine/world-info-entries.js';
import type { WorldInfoMetadata } from '../../shared/engine/world-info-timed-effects.js';

type Books = Record<string, Record<number, WorldInfoEntry>>;
type ScanOptions = {
    chat?: string[];
    settings?: Partial<ScanSettings>;
    rolls?: number[];
    forced?: Map<string, ScanEntry>;
    metadata?: WorldInfoMetadata;
    getMetadata?: () => WorldInfoMetadata;
    books?: Partial<BookLinks> & { data: Books };
    dry?: boolean;
    onScanDone?: (pass: ScanPass) => void;
    extensionPrompts?: Record<string, { scan: boolean; value: string }>;
    scanContext?: Partial<ScanContext>;
    globalScanData?: WIGlobalScanData;
};

// Each book numbers its entries independently, just as a saved lorebook does.
function book(entries: Partial<WorldInfoEntry>[]): Record<number, WorldInfoEntry> {
    return entries.map((entry, uid) => ({
        uid,
        order: 10,
        key: ['port'],
        content: String(uid),
        position: 0,
        ...entry,
    }));
}

async function scan(
    entries: Partial<WorldInfoEntry>[],
    {
        chat = ['port'],
        settings = {},
        rolls = [],
        forced = new Map(),
        metadata = {},
        getMetadata = () => metadata,
        books = { data: {} },
        dry = false,
        onScanDone = undefined,
        extensionPrompts = {},
        scanContext = {},
        globalScanData = undefined,
    }: ScanOptions = {},
) {
    const calls: string[] = [];
    const passes: [number, number, ...string[]][] = [];
    const activated: string[] = [];
    const data: Books = { atlas: book(entries), ...books.data };
    const source = {
        global: ['atlas'],
        character: {},
        charLore: [],
        strategy: 1,
        ...books,

        load: async (name: string) => ({ entries: data[name] }),
        getCharaFilename: () => 'Mira',
        onLoaded: () => calls.push('loaded'),
    };
    const prompt = await activateWorldInfo({
        chat,
        maxContext: 1000,
        forced,
        isDryRun: dry,
        globalScanData,
        settings: { depth: 1, budget: 25, budgetCap: 0, minActivations: 0, minActivationsDepthMax: 0, ...settings },
        getSortedEntries: () => loadWorldInfoEntries(source),
        getMetadata,
        getScanContext: () => ({
            extensionPrompts,
            systemRole: 0,
            persona: 'ivy.png',
            character: 'Mira',
            tags: ['crew'],
            updateAuthorsNote: () => {},
            ...scanContext,
        }),
        getExtensionPromptByName: async (name) => {
            calls.push('inject ' + name);
            return extensionPrompts[name].value;
        },
        substituteParams: (text) => {
            calls.push('macro ' + text);
            return text.replace('{{place}}', 'port');
        },
        getTokenCount: (text) => {
            calls.push('count ' + text);
            return text.length;
        },
        random: () => {
            calls.push('roll');
            const roll = rolls.shift();
            if (roll === undefined) throw new Error('No World Info roll left in the test fixture');
            return roll;
        },
        applyRegex: (text, depth) => {
            calls.push('regex ' + text + '/' + depth);
            return text;
        },
        onOverflow: () => calls.push('overflow'),
        onScanDone: (args) => {
            calls.push('scan');
            passes.push([args.state.current, args.state.next, ...args.activated.entries.keys()]);
            onScanDone?.(args);
        },
        onActivated: (items) => {
            calls.push('activated');
            activated.push(...items.map((item) => item.content));
        },
    });
    return { prompt, activated, passes, calls };
}

test.each([
    ['port', [1, 2]],
    ['port rain', [0, 1]],
    ['port rain fog', [0, 3]],
    ['rain fog', []],
])('secondary keys in all four logic modes with "%s"', async (message, matches) => {
    const entries = [0, 1, 2, 3].map((selectiveLogic) => ({
        selective: true,
        selectiveLogic,
        keysecondary: ['rain', 'fog'],
    }));
    expect((await scan(entries, { chat: [message] })).activated).toEqual(matches.map(String));
});

test('entry overrides, regex, scan depth and character filters', async () => {
    const { activated } = await scan(
        [
            {},
            { caseSensitive: false },
            { matchWholeWords: false },
            { key: ['/PORT/i'] },
            { scanDepth: 2 },
            { scanDepth: 0 },
            { constant: true, disable: true },
            { constant: true, characterFilter: { names: ['Mira'], tags: ['crew'] } },
            { constant: true, characterFilter: { tags: ['crew'], isExclude: true } },
            { key: ['{{place}}'], scanDepth: 2, triggers: ['continue'] },
            { key: ['harbour'], matchScenario: true },
            { key: ['tide'] },
        ],
        {
            chat: ['Port seaport', 'port'],
            settings: { caseSensitive: true, wholeWords: true },
            globalScanData: { trigger: 'normal', scenario: 'harbour' } as WIGlobalScanData,
            extensionPrompts: { note: { scan: true, value: 'tide' } },
        },
    );
    expect(activated).toEqual(['1', '2', '3', '4', '7', '10', '11']);
});

test('character filters combine alternatives, requirements and exclusions without rewriting old include lists', async () => {
    const character = { type: 'character', name: 'Mira', state: 'oneOf' };
    const tag = { type: 'tag', name: 'crew', state: 'required' };
    const persona = { type: 'persona', name: 'ivy.png', state: 'required' };
    const { activated, prompt } = await scan([
        { characterFilter: [character, tag, persona], position: undefined },
        { characterFilter: [tag, { ...persona, state: 'excluded' }] },
        { characterFilter: [character, { ...persona, name: 'other.png' }] },
        { characterFilter: [{ ...character, name: 'Bram' }, tag] },
        {
            characterFilter: [
                { ...character, name: 'Bram' },
                { ...tag, state: 'oneOf' },
            ],
        },
        { characterFilter: { names: ['Mira', 'Bram'], tags: ['crew', 'other'] } },
        { characterFilter: { names: ['Bram'], tags: ['crew'] } },
        { characterFilter: [{ type: 'persona', name: 'ivy.png', exclude: true }] },
    ]);
    expect(activated).toEqual(['0', '4', '5']);
    expect(prompt.worldInfoBefore).toBe('5\n4\n0');
});

test('legacy filters skip unavailable tags in a neutral chat but check an empty tag list', async () => {
    const entries = [
        { characterFilter: { tags: ['crew'] } },
        { characterFilter: { tags: ['crew'], isExclude: true } },
        { characterFilter: { names: ['Mira'], tags: ['crew'] } },
        { characterFilter: [{ type: 'tag', name: 'crew', state: 'required' }] },
    ];
    const neutral = await scan(entries, { scanContext: { character: undefined, tags: undefined } });
    expect(neutral.activated).toEqual(['0', '1']);
    const untagged = await scan(entries, { scanContext: { tags: [] } });
    expect(untagged.activated).toEqual(['1']);
});

test('externally activated content competes for the budget at its original priority', async () => {
    const external = { ...book([{}])[0], uid: 1, world: 'atlas', content: 'B' } as ScanEntry;
    const entries = [{ order: 20, content: 'A' }, { key: [] }];
    const forced = () => new Map([['atlas.1', external]]);
    expect((await scan(entries, { forced: forced() })).activated).toEqual(['A', 'B']);
    expect((await scan(entries, { forced: forced(), settings: { budgetCap: 4 } })).activated).toEqual(['A']);
});

test('recursion excludes blocked matches, skips prevented text and observes the step limit', async () => {
    const entries = [
        { content: 'fog' },
        { key: ['fog'], content: 'rain' },
        { key: ['rain'] },
        { key: ['fog'], excludeRecursion: true },
        { content: 'wave', preventRecursion: true },
        { key: ['wave'] },
        { constant: true, delayUntilRecursion: true },
    ];
    const settings = { recursive: true, maxRecursionSteps: 2 };
    const result = await scan(entries, { settings });
    expect(result.activated).toEqual(['fog', 'wave', 'rain', '6']);
    expect(result.passes).toEqual([
        [1, 2, 'atlas.0', 'atlas.4'],
        [2, 2, 'atlas.0', 'atlas.4', 'atlas.1', 'atlas.6'],
    ]);
    expect((await scan(entries, { settings: { recursive: true } })).activated).toEqual([
        'fog',
        'wave',
        'rain',
        '6',
        '2',
    ]);
});

test('minimum activations widens the scan, but respects fixed entry depths', async () => {
    const { passes } = await scan([{}, { scanDepth: 1 }], { chat: ['', 'port'], settings: { minActivations: 1 } });
    expect(passes).toEqual([
        [1, 3],
        [3, 0, 'atlas.0'],
    ]);
});

test('groups score before priority, and weighted draws precede probability at inclusive boundaries', async () => {
    const { activated, calls } = await scan(
        [
            { group: 'weather', groupWeight: 1 },
            { group: 'weather', groupWeight: 3 },
            { group: 'tide', groupOverride: true },
            { group: 'tide', groupOverride: true, order: 11 },
            { group: 'sky', groupOverride: true },
            { group: 'sky', key: ['port', 'rain'] },
            { useProbability: true, probability: 50 },
            { useProbability: true, probability: 50 },
        ],
        { chat: ['port rain'], settings: { groupScoring: true }, rolls: [0.25, 0.5, 0.501] },
    );
    expect(activated).toEqual(['3', '0', '5', '6']);
    expect(calls.filter((call) => call === 'roll')).toHaveLength(3);
});

test('budget equality rejects an entry, but later exempt entries still run', async () => {
    const { activated, calls } = await scan(
        [
            { key: ['{{place}}'], content: 'A', useProbability: true, probability: 99 },
            { content: 'B' },
            { content: 'C' },
            { content: 'D', ignoreBudget: true },
        ],
        { settings: { budgetCap: 4, overflowAlert: true }, rolls: [0.3] },
    );
    expect(activated).toEqual(['A', 'D']);
    expect(calls).toEqual([
        'loaded',
        'macro {{place}}',
        'macro port',
        'macro port',
        'macro port',
        'count ',
        'roll',
        'macro A',
        'count A\n',
        'macro B',
        'count A\nB\n',
        'overflow',
        'macro D',
        'scan',
        'regex A/null',
        'regex D/null',
        'activated',
    ]);
});

test('delay, sticky and protected cooldown follow chat length, including a retry and dry run', async () => {
    const metadata: WorldInfoMetadata = {};
    const run = async (length: number, text: string, dry = false) =>
        scan([{ delay: 2, sticky: 2, cooldown: 2 }], {
            metadata,
            chat: [text, ...Array(length - 1).fill('')],
            dry,
        });
    expect((await run(1, 'port')).activated).toEqual([]);
    expect((await run(2, 'port')).activated).toEqual(['0']);
    const saved = structuredClone(metadata);
    expect((await run(3, '', true)).prompt.worldInfoString).toBe('');
    expect(metadata).toEqual(saved);
    expect((await run(3, '')).activated).toEqual(['0']);
    expect((await run(4, 'port')).activated).toEqual([]);
    expect(metadata.timedWorldInfo?.cooldown['atlas.0']).toMatchObject({ start: 4, end: 6, protected: true });
    expect((await run(4, 'port')).activated).toEqual([]);
    expect((await run(5, 'port')).activated).toEqual([]);
    expect((await run(6, 'port')).activated).toEqual(['0']);
});

test.each(['loading', 'scan done'])(
    'a chat switch during %s keeps timed effects in the original chat',
    async (when) => {
        const original = {};
        const next = {};
        let current = original;
        const pending = scan([{ sticky: 2, cooldown: 3 }], {
            getMetadata: () => current,
            onScanDone: () => {
                current = next;
            },
        });
        if (when === 'loading') current = next;
        await pending;
        expect(next).toEqual({});
        expect(original).toMatchObject({
            timedWorldInfo: { sticky: { 'atlas.0': { end: 3 } }, cooldown: { 'atlas.0': { end: 4 } } },
        });
    },
);

test.each([
    [0, ['chat', 'persona', 'global', 'extra', 'character']],
    [1, ['chat', 'persona', 'extra', 'character', 'global']],
    [2, ['chat', 'persona', 'global', 'extra', 'character']],
])('book precedence, duplicate links and equal orders with strategy %i', async (strategy, expected) => {
    const books = {
        strategy,
        chat: 'chat',
        persona: 'persona',
        character: { data: { extensions: { world: 'character' } } },
        charLore: [{ name: 'Mira', extraBooks: ['atlas', 'extra', 'chat', 'persona', 'character'] }],
        data: Object.fromEntries(
            ['chat', 'persona', 'extra', 'character'].map((name) => [
                name,
                book([{ content: name, order: name === 'character' ? 1 : 10 }]),
            ]),
        ),
    };
    const result = await scan([{ content: 'global' }], { books });
    expect(result.activated).toEqual(expected);
});

test('decorators and scan listeners act before position grouping and depth regex', async () => {
    const entries = Array.from({ length: 8 }, (_, position) => ({ position, outletName: 'sea' }));
    const { prompt, calls } = await scan(
        [...entries, { content: '@@dont_activate\nhidden' }, { key: [], content: '@@activate\nforced' }],
        {
            onScanDone: ({ activated }) => {
                const entry = activated.entries.get('atlas.0');
                if (!entry) throw new Error('Expected atlas.0 to be active');
                entry.content = 'edited';
            },
        },
    );
    expect(prompt).toEqual({
        worldInfoBefore: 'forced\nedited',
        worldInfoAfter: '1',
        worldInfoString: 'forced\nedited1',
        worldInfoExamples: [
            { position: 1, content: '6' },
            { position: 0, content: '5' },
        ],
        anBefore: ['2'],
        anAfter: ['3'],
        worldInfoDepth: [{ depth: undefined, role: 0, entries: ['4'] }],
        outletEntries: { sea: ['7'] },
    });
    expect(calls).toContain('regex 4/4');
});

test('listeners can extend scanning, and a failed probability check is final', async () => {
    const { activated, calls, passes } = await scan([{ useProbability: true, probability: 20 }, { key: ['tide'] }], {
        rolls: [0.5, 0.1],
        onScanDone: ({ state, sortedEntries }) => {
            if (state.loopCount === 1) {
                state.next = 2;
                sortedEntries[1].constant = true;
            }
        },
    });
    expect(activated).toEqual(['1']);
    expect(passes).toEqual([
        [1, 0],
        [2, 0, 'atlas.1'],
    ]);
    expect(calls.filter((call) => call === 'roll')).toHaveLength(1);
});

test('losing two inclusion groups leaves unrelated entries active', async () => {
    const { activated } = await scan([
        { group: 'a, b' },
        { group: 'a', groupOverride: true },
        { group: 'b', groupOverride: true },
        {},
    ]);
    expect(activated).toEqual(['1', '2', '3']);
});
