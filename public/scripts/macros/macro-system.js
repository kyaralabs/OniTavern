import { chevrotain, droll, moment, seedrandom } from '../../lib.js';
import {
    name1,
    name2,
    characters,
    chat,
    chat_metadata,
    extension_prompts,
    getCharacterCardFieldsLazy,
    getCurrentChatId,
    getGeneratingModel,
    getMaxContextTokens,
    getMaxPromptTokens,
    getMaxResponseTokens,
} from '../../script.js';
import { parseMesExamples } from '#shared/chat-completion-history.js';
import { groups, selected_group } from '../group-chats.js';
import { isMobile } from '../RossAscends-mods.js';
import { timestampToMoment } from '../utils.js';
import { inject_ids } from '../constants.js';
import { eventSource, event_types } from '../events.js';
import { findExtension, getContext } from '../extensions.js';
import { initializeMacroRuntime } from '#shared/macros/runtime.js';
import { MacroRegistry, MacroCategory, MacroValueType } from '#shared/macros/MacroRegistry.js';

export { getLastMessageId } from '#shared/macros/chat-macros.js';
export { initRegisterMacros, substituteParams } from '#shared/macros/macro-system.js';
export { MacroCategory };

initializeMacroRuntime({
    chevrotain,
    droll,
    moment,
    seedrandom,
    get variables() {
        return getContext().variables;
    },
    get name1() {
        return name1;
    },
    get name2() {
        return name2;
    },
    get characters() {
        return characters;
    },
    get groups() {
        return groups;
    },
    get selectedGroup() {
        return selected_group;
    },
    get chat() {
        return chat;
    },
    get chatMetadata() {
        return chat_metadata;
    },
    getCharacterCardFieldsLazy,
    getCurrentChatId,
    getGeneratingModel,
    getMaxContextTokens,
    getMaxPromptTokens,
    getMaxResponseTokens,
    parseMesExamples,
    timestampToMoment,
    isMobile,
    getInput: () => /** @type {HTMLTextAreaElement} */ (document.querySelector('#send_textarea'))?.value ?? '',
    getFirstDisplayedMessageId: () => document.querySelector('#chat .mes')?.getAttribute('mesid'),
    getOutlet: (name) => extension_prompts[inject_ids.CUSTOM_WI_OUTLET(name)]?.value,
    hasExtension: (name) => findExtension(name)?.enabled ?? false,
    onGenerationStarted: (handler) => eventSource.on(event_types.GENERATION_STARTED, handler),
    onChatChanged: (handler) => eventSource.on(event_types.CHAT_CHANGED, handler),
});

export const macros = {
    registry: MacroRegistry,
    category: MacroCategory,
    valueType: MacroValueType,
    register: MacroRegistry.registerMacro.bind(MacroRegistry),
};
