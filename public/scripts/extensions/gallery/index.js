import { eventSource, this_chid, characters, getRequestHeaders, event_types } from '../../../script.js';
import { groups, selected_group } from '../../group-chats.js';
import {
    loadFileToDocument,
    delay,
    getBase64Async,
    getSanitizedFilename,
    saveBase64AsFile,
    getFileExtension,
    getVideoThumbnail,
    clamp,
} from '../../utils.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { DragAndDropHandler } from '../../dragdrop.js';
import { commonEnumProviders } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { t, translate } from '../../i18n.js';
import { openPopout, removePopout } from '../../popout.js';
import { Popup } from '../../popup.js';
import { deleteMediaFromServer } from '../../chats.js';
import { MEDIA_REQUEST_TYPE, VIDEO_EXTENSIONS } from '../../constants.js';

const isVideo = (/** @type {string} */ url) => VIDEO_EXTENSIONS.some((ext) => new RegExp(`.${ext}$`, 'i').test(url));
const extensionFolderPath = new URL('./', import.meta.url).href;
let galleryRequest = 0;
/** @type {Promise<void>} */
let galleryResources;

const SORT = Object.freeze({
    NAME_ASC: { value: 'nameAsc', field: 'name', order: 'asc', label: t`Name (A-Z)` },
    NAME_DESC: { value: 'nameDesc', field: 'name', order: 'desc', label: t`Name (Z-A)` },
    DATE_DESC: { value: 'dateDesc', field: 'date', order: 'desc', label: t`Newest` },
    DATE_ASC: { value: 'dateAsc', field: 'date', order: 'asc', label: t`Oldest` },
});

const defaultSettings = Object.freeze({
    folders: {},
    sort: SORT.DATE_ASC.value,
});

/**
 * Initializes the settings for the gallery extension.
 */
function initSettings() {
    let shouldSave = false;
    const context = SillyTavern.getContext();
    if (!context.extensionSettings.gallery) {
        context.extensionSettings.gallery = structuredClone(defaultSettings);
        shouldSave = true;
    }
    for (const key of Object.keys(defaultSettings)) {
        if (!Object.hasOwn(context.extensionSettings.gallery, key)) {
            context.extensionSettings.gallery[key] = structuredClone(defaultSettings[key]);
            shouldSave = true;
        }
    }
    if (shouldSave) {
        context.saveSettingsDebounced();
    }
}

/**
 * Retrieves the gallery folder for a given character.
 * @param {Character} char Character data
 * @returns {string} The gallery folder for the character
 */
function getGalleryFolder(char) {
    return SillyTavern.getContext().extensionSettings.gallery.folders[char?.avatar] ?? char?.name;
}

/**
 * Retrieves a list of gallery items based on a given URL. This function calls an API endpoint
 * to get the filenames and then constructs the item list.
 *
 * @param {string} url - The base URL to retrieve the list of images.
 * @returns {Promise<Array>} - Resolves with an array of gallery item objects, rejects on error.
 */
async function getGalleryItems(url) {
    const sortValue = getSortOrder();
    const sortObj = Object.values(SORT).find((it) => it.value === sortValue) ?? SORT.DATE_ASC;
    const response = await fetch('/api/images/list', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            folder: url,
            sortField: sortObj.field,
            sortOrder: sortObj.order,
            type: MEDIA_REQUEST_TYPE.IMAGE | MEDIA_REQUEST_TYPE.VIDEO,
        }),
    });

    const folder = (await getSanitizedFilename(url)).replace(/[%#?]/g, encodeURIComponent);

    const data = await response.json();
    const items = [];

    for (const file of data) {
        const src = `user/images/${folder}/${file.replace(/[%#?]/g, encodeURIComponent)}`;
        const item = {
            src,
            srct: src,
            title: '', // Optional title for each item
        };

        if (isVideo(file)) {
            try {
                // 150px of max height with some allowance for various aspect ratios
                const maxSide = Math.round(150 * 1.5);
                item.srct = await getVideoThumbnail(item.src, maxSide, maxSide);
            } catch (error) {
                console.error('Failed to generate video thumbnail for gallery:', error);
            }
        }

        items.push(item);
    }

    return items;
}

/**
 * Retrieves a list of gallery folders. This function calls an API endpoint
 * @returns {Promise<string[]>} - Resolves with an array of gallery folders.
 */
async function getGalleryFolders() {
    try {
        const response = await fetch('/api/images/folders', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        if (!response.ok) {
            throw new Error(`HTTP error. Status: ${response.status}`);
        }
        const data = await response.json();
        return data;
    } catch (error) {
        console.error('Failed to fetch gallery folders:', error);
        return [];
    }
}

/**
 * Deletes a gallery item based on the provided URL.
 * @param {string} url - The URL of the image to be deleted.
 */
async function deleteGalleryItem(url) {
    const isDeleted = await deleteMediaFromServer(url, false);
    if (isDeleted) {
        toastr.success(t`Image deleted successfully.`);
    }
}

/**
 * Sets the sort order for the gallery.
 * @param {string} order Sort order
 */
function setSortOrder(order) {
    const context = SillyTavern.getContext();
    context.extensionSettings.gallery.sort = order;
    context.saveSettingsDebounced();
}

/**
 * Retrieves the current sort order for the gallery.
 * @returns {string} The current sort order for the gallery.
 */
function getSortOrder() {
    return SillyTavern.getContext().extensionSettings.gallery.sort ?? defaultSettings.sort;
}

/**
 * @param {HTMLElement} panel
 * @param {object[]} items
 * @param {Function} onOpen
 */
async function initGallery(panel, items, onOpen) {
    // Exposed defaults for future tweaking
    const thumbnailHeight = 150;
    const paginationVisiblePages = 5;
    const paginationMaxLinesPerPage = 2;
    const galleryMaxRows = clamp(Math.floor((window.innerHeight * 0.9 - 75) / thumbnailHeight), 1, 10);

    const gallery = $(panel).find('#gallery-items');
    gallery.nanogallery2({
        items: items,
        thumbnailWidth: 'auto',
        thumbnailHeight: thumbnailHeight,
        paginationVisiblePages: paginationVisiblePages,
        paginationMaxLinesPerPage: paginationMaxLinesPerPage,
        galleryMaxRows: galleryMaxRows,
        galleryPaginationTopButtons: false,
        galleryNavigationOverlayButtons: true,
        galleryPaginationMode: 'rectangles',
        galleryTheme: {
            navigationBar: { background: 'none', borderTop: '', borderBottom: '', borderRight: '', borderLeft: '' },
            navigationBreadcrumb: { background: '#111', color: '#fff', colorHover: '#ccc', borderRadius: '4px' },
            navigationFilter: {
                color: '#ddd',
                background: '#111',
                colorSelected: '#fff',
                backgroundSelected: '#111',
                borderRadius: '4px',
            },
            navigationPagination: { background: '#111', color: '#fff', colorHover: '#ccc', borderRadius: '4px' },
            thumbnail: {
                background: '#444',
                backgroundImage: 'linear-gradient(315deg, #111 0%, #445 90%)',
                borderColor: '#000',
                borderRadius: '0px',
                labelOpacity: 1,
                labelBackground: 'rgba(34, 34, 34, 0)',
                titleColor: '#fff',
                titleBgColor: 'transparent',
                titleShadow: '',
                descriptionColor: '#ccc',
                descriptionBgColor: 'transparent',
                descriptionShadow: '',
                stackBackground: '#aaa',
            },
            thumbnailIcon: { padding: '5px', color: '#fff', shadow: '' },
            pagination: {
                background: '#181818',
                backgroundSelected: '#666',
                color: '#fff',
                borderRadius: '2px',
                shapeBorder: '3px solid var(--SmartThemeQuoteColor)',
                shapeColor: '#444',
                shapeSelectedColor: '#aaa',
            },
        },
        galleryDisplayMode: 'pagination',
        fnThumbnailOpen: onOpen,
        fnThumbnailInit: function (/** @type {JQuery<HTMLElement>} */ $thumbnail, /** @type {{src: string}} */ item) {
            if (!item?.src) return;
            $thumbnail.attr('title', decodeURIComponent(String(item.src).split('/').pop()));
        },
    });

    panel.addEventListener('close', () => gallery.nanogallery2('destroy'), { once: true });

    // Let thumbnails populate before measuring the final layout.
    await delay(100);
    if (panel.isConnected) gallery.nanogallery2('resize');
}

async function loadGalleryResources() {
    await loadFileToDocument(`${extensionFolderPath}nanogallery2.woff.min.css`, 'css');
    await loadFileToDocument(`${extensionFolderPath}jquery.nanogallery2.min.js`, 'js');
    toastr.info(
        'Images can also be found in the folder `user/images`',
        'Drag and drop images onto the gallery to upload them',
        { timeOut: 6000 },
    );
}

async function showCharGallery(deleteMode = false) {
    const request = ++galleryRequest;
    const url = selected_group || getGalleryFolder(characters[this_chid]);
    try {
        galleryResources ??= loadGalleryResources().catch((error) => {
            galleryResources = undefined;
            throw error;
        });
        const [items, folders] = await Promise.all([getGalleryItems(url), getGalleryFolders(), galleryResources]);
        // A later request, chat change or close supersedes this one.
        const previous = document.getElementById('gallery');
        if (request !== galleryRequest || previous?.inert) return;
        removePopout(previous);
        await openGalleryPanel(url, folders, items, deleteMode);
    } catch (err) {
        console.error(err);
    }
}

/**
 * @param {File} file
 * @param {string} url Gallery folder
 */
async function uploadFile(file, url) {
    try {
        // Convert the file to a base64 string
        const fileBase64 = await getBase64Async(file);
        const base64Data = fileBase64.split(',')[1];
        const extension = getFileExtension(file);
        const path = await saveBase64AsFile(base64Data, url, '', extension);

        toastr.success(t`File uploaded successfully. Saved at: ${path}`);
    } catch (error) {
        console.error('There was an issue uploading the file:', error);

        // Replacing alert with toastr error notification
        toastr.error(t`Failed to upload the file.`);
    }
}

/**
 * @param {string} url Gallery folder
 * @param {string[]} folders
 * @param {object[]} items
 * @param {boolean} deleteMode
 */
async function openGalleryPanel(url, folders, items, deleteMode) {
    const panel = openPopout({ id: 'gallery', className: 'no-scrollbar' });
    panel.addEventListener('close', () => galleryRequest++, { once: true });
    const header = document.createElement('div');
    header.className = 'gallery-header flex-container justifySpaceBetween alignItemsBaseline';
    const titleText = document.createElement('span');
    titleText.textContent = t`Image Gallery`;
    header.append(titleText);

    // Create a container for the controls
    const controlsContainer = document.createElement('div');
    controlsContainer.classList.add('flex-container', 'alignItemsCenter');

    const sortSelect = document.createElement('select');
    sortSelect.classList.add('gallery-sort-select');

    for (const sort of Object.values(SORT)) {
        const option = document.createElement('option');
        option.value = sort.value;
        option.textContent = sort.label;
        sortSelect.appendChild(option);
    }

    sortSelect.addEventListener('change', async () => {
        setSortOrder(sortSelect.value);
        await showCharGallery();
    });

    sortSelect.value = getSortOrder();
    controlsContainer.appendChild(sortSelect);

    // Create the "Add Image" button
    const addImageButton = document.createElement('div');
    addImageButton.classList.add('menu_button', 'menu_button_icon', 'interactable');
    addImageButton.title = 'Add Image';
    addImageButton.innerHTML = '<i class="fa-solid fa-plus fa-fw"></i><div>Add Image</div>';

    // Create a hidden file input
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*,video/*';
    fileInput.multiple = true;
    fileInput.hidden = true;

    // Trigger file input when the button is clicked
    addImageButton.addEventListener('click', () => {
        fileInput.click();
    });

    /** @param {File[]} files */
    async function uploadFiles(files) {
        if (!files.length) return;
        for (const file of files) await uploadFile(file, url);
        if (panel.isConnected && !panel.inert) await showCharGallery();
    }
    fileInput.addEventListener('change', () => uploadFiles(Array.from(fileInput.files)));
    controlsContainer.appendChild(addImageButton);
    header.append(controlsContainer);
    panel.append(header, fileInput);

    const topBarElement = document.createElement('div');
    topBarElement.classList.add('flex-container', 'alignItemsCenter');

    const onChangeFolder = async () => {
        try {
            const newUrl = await getSanitizedFilename(galleryFolderInput.value);
            if (!panel.isConnected || panel.inert) return;
            updateGalleryFolder(newUrl);
            await showCharGallery();
            toastr.info(t`Gallery folder changed to ${newUrl}`);
        } catch (error) {
            console.error('Failed to change gallery folder:', error);
            toastr.error(error?.message || t`Unknown error`, t`Failed to change gallery folder`);
        }
    };

    const onRestoreFolder = async () => {
        try {
            restoreGalleryFolder();
            await showCharGallery();
        } catch (error) {
            console.error('Failed to restore gallery folder:', error);
            toastr.error(error?.message || t`Unknown error`, t`Failed to restore gallery folder`);
        }
    };

    const galleryFolderInput = document.createElement('input');
    galleryFolderInput.type = 'text';
    galleryFolderInput.placeholder = t`Folder Name`;
    galleryFolderInput.title = t`Enter a folder name to change the gallery folder`;
    galleryFolderInput.value = url;
    galleryFolderInput.classList.add('text_pole', 'gallery-folder-input', 'flex1');
    galleryFolderInput.addEventListener('keyup', (event) => {
        if (event.key === 'Enter') onChangeFolder();
    });

    const galleryFolderAccept = document.createElement('div');
    galleryFolderAccept.classList.add('right_menu_button', 'fa-solid', 'fa-check', 'fa-fw');
    galleryFolderAccept.title = t`Change gallery folder`;
    galleryFolderAccept.addEventListener('click', onChangeFolder);

    const galleryDeleteMode = document.createElement('div');
    galleryDeleteMode.classList.add('right_menu_button', 'fa-solid', 'fa-trash', 'fa-fw');
    galleryDeleteMode.classList.toggle('warning', deleteMode);
    galleryDeleteMode.title = t`Delete mode`;
    galleryDeleteMode.addEventListener('click', () => {
        deleteMode = !deleteMode;
        galleryDeleteMode.classList.toggle('warning', deleteMode);
        if (deleteMode) {
            toastr.info(t`Delete mode is ON. Click on images you want to delete.`);
        }
    });

    const galleryFolderRestore = document.createElement('div');
    galleryFolderRestore.classList.add('right_menu_button', 'fa-solid', 'fa-recycle', 'fa-fw');
    galleryFolderRestore.title = t`Restore gallery folder`;
    galleryFolderRestore.addEventListener('click', onRestoreFolder);

    topBarElement.appendChild(galleryFolderInput);
    topBarElement.appendChild(galleryFolderAccept);
    topBarElement.appendChild(galleryDeleteMode);
    topBarElement.appendChild(galleryFolderRestore);
    panel.append(topBarElement);

    // Populate the gallery folder input with a list of available folders
    $(galleryFolderInput)
        .autocomplete({
            source: (i, o) => {
                const term = i.term.toLowerCase();
                const filtered = folders.filter((f) => f.toLowerCase().includes(term));
                o(filtered);
            },
            select: (_, u) => {
                galleryFolderInput.value = u.item.value;
                onChangeFolder();
            },
            minLength: 0,
        })
        .on('focus', () => $(galleryFolderInput).autocomplete('search', ''));

    const grid = document.createElement('div');
    grid.id = 'gallery-items';
    panel.append(grid);
    const drop = new DragAndDropHandler('#gallery-items', uploadFiles);
    panel.addEventListener('close', () => drop.destroy(), { once: true });
    await initGallery(panel, items, (selection) => onThumbnailOpen(panel, selection, deleteMode));
}

/**
 * Sets the gallery folder to a new URL.
 * @param {string} newUrl - The new URL to set for the gallery folder.
 */
function updateGalleryFolder(newUrl) {
    if (!newUrl) {
        throw new Error('Folder name cannot be empty');
    }
    const context = SillyTavern.getContext();
    if (context.groupId) {
        throw new Error('Cannot change gallery folder in group chat');
    }
    if (context.characterId === undefined) {
        throw new Error('Character is not selected');
    }
    const avatar = context.characters[context.characterId]?.avatar;
    const name = context.characters[context.characterId]?.name;
    if (!avatar) {
        throw new Error('Character PNG ID is not found');
    }
    if (newUrl === name) {
        // Default folder name is picked, remove the override
        delete context.extensionSettings.gallery.folders[avatar];
    } else {
        // Custom folder name is provided, set the override
        context.extensionSettings.gallery.folders[avatar] = newUrl;
    }
    context.saveSettingsDebounced();
}

/**
 * Restores the gallery folder to the default value.
 */
function restoreGalleryFolder() {
    const context = SillyTavern.getContext();
    if (context.groupId) {
        throw new Error('Cannot change gallery folder in group chat');
    }
    if (context.characterId === undefined) {
        throw new Error('Character is not selected');
    }
    const avatar = context.characters[context.characterId]?.avatar;
    if (!avatar) {
        throw new Error('Character PNG ID is not found');
    }
    const existingOverride = context.extensionSettings.gallery.folders[avatar];
    if (!existingOverride) {
        throw new Error('No folder override found');
    }
    delete context.extensionSettings.gallery.folders[avatar];
    context.saveSettingsDebounced();
}

/** @param {string} url Image or video to show in a separate panel */
function openGalleryMedia(url) {
    const mediaElement = isVideo(url) ? document.createElement('video') : document.createElement('img');
    mediaElement.src = url;
    if (mediaElement instanceof HTMLVideoElement) {
        mediaElement.controls = true;
        mediaElement.autoplay = true;
    } else {
        mediaElement.draggable = false;
    }
    openPopout({ className: 'gallery-media' }).append(mediaElement);
}

/**
 * @param {HTMLElement} panel
 * @param {Array<{responsiveURL: () => string}>} items
 * @param {boolean} deleteMode
 */
async function onThumbnailOpen(panel, items, deleteMode) {
    if (!items?.length || !panel.isConnected) return;
    const url = items[0].responsiveURL();
    if (!deleteMode) {
        openGalleryMedia(url);
        return;
    }
    if (await Popup.show.confirm(t`Are you sure you want to delete this image?`, url)) {
        await deleteGalleryItem(url);
        if (panel.isConnected) await showCharGallery(true);
    }
}

// Registers a simple command for opening the char gallery.
SlashCommandParser.addCommandObject(
    SlashCommand.fromProps({
        name: 'show-gallery',
        aliases: ['sg'],
        callback: () => {
            showCharGallery();
            return '';
        },
        helpString: 'Shows the gallery.',
    }),
);
SlashCommandParser.addCommandObject(
    SlashCommand.fromProps({
        name: 'list-gallery',
        aliases: ['lg'],
        callback: listGalleryCommand,
        returns: 'list of images',
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'char',
                description: 'character name',
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: commonEnumProviders.characters('character'),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'group',
                description: 'group name',
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: commonEnumProviders.characters('group'),
            }),
        ],
        helpString: 'List images in the gallery of the current char / group or a specified char / group.',
    }),
);

async function listGalleryCommand(args) {
    try {
        let url =
            args.char ??
            (args.group ? groups.find((it) => it.name == args.group)?.id : null) ??
            (selected_group || this_chid);
        if (!args.char && !args.group && !selected_group && this_chid !== undefined) {
            url = getGalleryFolder(characters[this_chid]);
        }

        const items = await getGalleryItems(url);
        return JSON.stringify(items.map((it) => it.src));
    } catch (err) {
        console.error(err);
    }
    return JSON.stringify([]);
}

function addGalleryWandButton() {
    const showGalleryContainer =
        document.getElementById('gallery_wand_container') || document.getElementById('extensionsMenu');
    if (!(showGalleryContainer instanceof HTMLElement)) {
        return;
    }
    const showGalleryButton = document.createElement('div');
    showGalleryButton.id = 'show_gallery_wand_button';
    showGalleryButton.classList.add('list-group-item', 'flex-container', 'flexGap5');
    const showGalleryIcon = document.createElement('div');
    showGalleryIcon.classList.add('fa-solid', 'fa-sd-card', 'extensionsMenuExtensionButton');
    const showGalleryText = document.createElement('span');
    showGalleryText.textContent = translate('Show Gallery');
    showGalleryButton.appendChild(showGalleryIcon);
    showGalleryButton.appendChild(showGalleryText);
    showGalleryButton.addEventListener('click', () => {
        showCharGallery();
    });
    showGalleryContainer.appendChild(showGalleryButton);
}

// On extension load, ensure the settings are initialized
export async function init() {
    initSettings();
    eventSource.on(event_types.CHAT_CHANGED, () => {
        galleryRequest++;
        removePopout(document.getElementById('gallery'));
    });
    eventSource.on(event_types.CHARACTER_RENAMED, (oldAvatar, newAvatar) => {
        const context = SillyTavern.getContext();
        const galleryFolder = context.extensionSettings.gallery.folders[oldAvatar];
        if (galleryFolder) {
            context.extensionSettings.gallery.folders[newAvatar] = galleryFolder;
            delete context.extensionSettings.gallery.folders[oldAvatar];
            context.saveSettingsDebounced();
        }
    });
    eventSource.on(event_types.CHARACTER_DELETED, (data) => {
        const avatar = data?.character?.avatar;
        if (!avatar) return;
        const context = SillyTavern.getContext();
        delete context.extensionSettings.gallery.folders[avatar];
        context.saveSettingsDebounced();
    });
    eventSource.on(event_types.CHARACTER_MANAGEMENT_DROPDOWN, (selectedOptionId) => {
        if (selectedOptionId === 'show_char_gallery') {
            showCharGallery();
        }
    });

    // Add an option to the dropdown
    $('#char-management-dropdown').append(
        $('<option>', {
            id: 'show_char_gallery',
            text: translate('Show Gallery'),
        }),
    );
    addGalleryWandButton();
}
