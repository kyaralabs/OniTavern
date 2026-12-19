import { getRequestHeaders } from '../script.js';
import { renderExtensionTemplateAsync } from './extensions.js';
import { t } from './i18n.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from './popup.js';

/**
 * @typedef {Object} Scraper
 * @property {string} name
 * @property {string} description
 * @property {string} iconClass
 * @property {() => Promise<File[]>} scrape
 */

/** @type {Scraper[]} The sources shown in the Data Bank, in menu order. */
export const dataBankScrapers = [
    {
        name: 'File',
        description: 'Upload a file from your computer.',
        iconClass: 'fa-solid fa-upload',
        scrape: pickFiles,
    },
    {
        name: 'Notepad',
        description: 'Create a text file from scratch.',
        iconClass: 'fa-solid fa-note-sticky',
        scrape: writeNote,
    },
    {
        name: 'Web',
        description: 'Download a page from the web.',
        iconClass: 'fa-solid fa-globe',
        scrape: downloadPages,
    },
];

/** @returns {Promise<File[]>} Selected files, or none if the picker was cancelled. */
function pickFiles() {
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.onchange = () => resolve(Array.from(input.files));
        input.oncancel = () => resolve([]);
        input.click();
    });
}

async function writeNote() {
    const template = $(await renderExtensionTemplateAsync('attachments', 'notepad'));
    const name = template.find('[name="notepadFileName"]').val(`Untitled - ${new Date().toLocaleString()}`);
    const content = template.find('[name="notepadFileContent"]');
    const result = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', {
        wide: true,
        large: true,
        okButton: 'Save',
        cancelButton: 'Cancel',
    });

    const text = String(content.val());
    if (result !== POPUP_RESULT.AFFIRMATIVE || !text) {
        return [];
    }

    return [new File([text], `Notepad - ${String(name.val()).trim()}.txt`, { type: 'text/plain' })];
}

async function downloadPages() {
    const template = $(await renderExtensionTemplateAsync('attachments', 'web-scrape'));
    const input = await callGenericPopup(template, POPUP_TYPE.INPUT, '', {
        okButton: 'Scrape',
        cancelButton: 'Cancel',
        rows: 4,
    });

    if (!input) {
        return [];
    }

    const files = [];
    const toast = toastr.info(t`Working, please wait...`);
    try {
        for (const line of String(input).split('\n')) {
            const link = line.trim();
            if (!link) continue;
            let domain;
            try {
                const url = new URL(link);
                if (url.protocol !== 'http:' && url.protocol !== 'https:') {
                    throw new Error('Invalid protocol');
                }
                domain = url.hostname;
                const response = await fetch('/api/search/visit', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ url: link }),
                });
                if (!response.ok) {
                    throw new Error(response.statusText);
                }
                const html = await response.text();
                const title = html.match(/<title>(.*?)<\/title>/i)?.[1] || 'webpage';
                files.push(new File([html], `${title} - ${domain} - ${Date.now()}.html`, { type: 'text/html' }));
            } catch (error) {
                console.error('Page import failed', error);
                toastr.error(domain ? t`Could not import a page from ${domain}.` : t`Invalid URL`, t`Data Bank`);
            }
        }
        return files;
    } finally {
        toastr.clear(toast);
    }
}
