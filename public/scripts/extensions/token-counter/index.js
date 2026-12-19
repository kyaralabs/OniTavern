import { getContext } from '../../extensions.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { getTokenCount } from '../../tokenizers.js';
import { resetScrollHeight, debounce } from '../../utils.js';
import { debounce_timeout } from '../../constants.js';
import { POPUP_TYPE, callGenericPopup } from '../../popup.js';
import { renderExtensionTemplateAsync } from '../../extensions.js';
import { t } from '../../i18n.js';

async function doTokenCounter() {
    const html = await renderExtensionTemplateAsync('token-counter', 'window');

    const dialog = $(html);
    const countDebounced = debounce(async () => {
        const text = String($('#token_counter_textarea').val());
        $('#token_counter_result').text(getTokenCount(text));
        if (!CSS.supports('field-sizing', 'content')) await resetScrollHeight($('#token_counter_textarea'));
    }, debounce_timeout.relaxed);
    dialog.find('#token_counter_textarea').on('input', () => countDebounced());

    callGenericPopup(dialog, POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true });
}

function doCount() {
    // get all of the messages in the chat
    const context = getContext();
    const messages = context.chat.filter((x) => x.mes && !x.is_system).map((x) => x.mes);

    //concat all the messages into a single string
    const allMessages = messages.join(' ');

    console.debug('All messages:', allMessages);

    //toastr success with the token count of the chat
    const count = getTokenCount(allMessages);
    toastr.success(`Estimated tokens: ${count}`);
    return count;
}

export function init() {
    const buttonHtml =
        `
        <div id="token_counter" class="list-group-item flex-container flexGap5">
            <div class="fa-solid fa-1 extensionsMenuExtensionButton" /></div>` +
        t`Token Counter` +
        '</div>';
    $('#token_counter_wand_container').append(buttonHtml);
    $('#token_counter').on('click', doTokenCounter);
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            name: 'count',
            callback: () => String(doCount()),
            returns: 'number of tokens',
            helpString: 'Estimates the number of tokens in the current chat.',
        }),
    );
}
