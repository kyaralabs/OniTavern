import { openPopout } from '../../../../popout.js';
import { QuickReplySettings } from '../QuickReplySettings.js';

export class ButtonUi {
    /** @type {HTMLElement} */ dom;

    constructor(/** @type {QuickReplySettings} */ settings) {
        this.settings = settings;
    }

    refresh() {
        this.dom?.remove();
        if (!this.settings.isEnabled) return;

        let holder = this.settings.isPopout ? this.renderPopout() : this.renderBar();
        if (this.settings.isCombined) {
            const buttons = document.createElement('div');
            buttons.classList.add('qr--buttons');
            holder.append(buttons);
            holder = buttons;
        }
        for (const config of [this.settings.config, this.settings.chatConfig, this.settings.charConfig]) {
            for (const link of config?.setList ?? []) {
                if (link.isVisible) holder.append(link.set.render());
            }
        }
    }

    renderBar() {
        const bar = document.createElement('div');
        this.dom = bar;
        bar.id = 'qr--bar';
        bar.classList.add('flex-container', 'flexGap5');
        if (this.settings.showPopoutButton) {
            bar.classList.add('popoutVisible');
            const trigger = document.createElement('div');
            trigger.id = 'qr--popoutTrigger';
            trigger.classList.add('menu_button', 'fa-solid', 'fa-window-restore');
            trigger.addEventListener('click', () => {
                this.settings.isPopout = true;
                this.settings.save();
            });
            bar.append(trigger);
        }
        document.getElementById('send_form').prepend(bar);
        return bar;
    }

    renderPopout() {
        // Save the close immediately so a concurrent chat refresh sees the bar state.
        this.dom = openPopout({ id: 'qr--popout', parent: document.body, animate: false });
        this.dom.addEventListener('close', () => {
            this.settings.isPopout = false;
            this.settings.save();
        });
        const body = document.createElement('div');
        body.classList.add('qr--body');
        this.dom.append(body);
        return body;
    }
}
