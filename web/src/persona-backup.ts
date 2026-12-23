import sanitize from 'sanitize-filename';
import { personaDataSchema, type PersonaData } from '../../shared/contracts/settings.ts';
import { downloadFile } from './download.ts';

export function backupPersonas({ personas, persona_descriptions, default_persona }: PersonaData) {
    const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const json = JSON.stringify({ personas, persona_descriptions, default_persona }, null, 2);
    downloadFile(`personas_${date}.json`, new Blob([json], { type: 'application/json' }));
}

export async function restorePersonas(file: File, data: PersonaData, avatars: string[]) {
    let backup: PersonaData;
    try {
        backup = personaDataSchema.parse(JSON.parse(await file.text()));
    } catch {
        throw new Error('Choose a valid persona backup JSON file.');
    }

    const personas = { ...data.personas };
    const descriptions = { ...data.persona_descriptions };
    const missing: string[] = [];
    const filenames = new Set(avatars.map((avatar) => avatar.normalize().toLowerCase()));
    let skipped = 0;
    for (const [avatar, name] of Object.entries(backup.personas)) {
        if (Object.hasOwn(personas, avatar)) {
            skipped++;
            continue;
        }
        if (!avatars.includes(avatar)) {
            // A placeholder upload must keep this exact key and remain visible in the server's image list.
            if (
                sanitize(avatar) !== avatar ||
                !/^.+\.(?:a?png|jpe?g|jfif|gif|webp|bmp|avif|svg|ico|tiff?|heic|heif|jxl)$/i.test(avatar)
            ) {
                throw new Error('Invalid portrait filename “' + avatar + '” in the backup.');
            }
            // A placeholder must not replace another portrait on a case-insensitive filesystem.
            const key = avatar.normalize().toLowerCase();
            if (filenames.has(key)) throw new Error('Conflicting portrait filename “' + avatar + '”.');
            filenames.add(key);
            missing.push(avatar);
        }
        personas[avatar] = name;
    }

    // A backup can fill in a missing description for an existing persona.
    for (const [avatar, description] of Object.entries(backup.persona_descriptions)) {
        if (Object.hasOwn(descriptions, avatar) || !Object.hasOwn(personas, avatar)) skipped++;
        else descriptions[avatar] = description;
    }
    const merged = { ...data, personas, persona_descriptions: descriptions };
    if (backup.default_persona) {
        if (Object.hasOwn(personas, backup.default_persona)) merged.default_persona = backup.default_persona;
        else skipped++;
    }
    return { data: merged, missing, skipped };
}
