import type { ChatRows } from './chat.ts';

type Row = ChatRows[number];

export function swipeIndex(row: Row) {
    return typeof row.swipe_id === 'number' ? row.swipe_id : 0;
}

// A saved message can predate swipes, or have newer edits than its active swipe.
// Work on copies so an abandoned generation cannot change the active alternative.
export function syncSwipe(row: Row, keepTemplate = false) {
    const { mes, send_date, gen_started, gen_finished, extra } = row;
    const id = swipeIndex(row);
    const swipes: unknown[] = Array.isArray(row.swipes) ? [...row.swipes] : [];
    const swipe_info: Row[] = Array.isArray(row.swipe_info) ? [...row.swipe_info] : [];
    if (!keepTemplate || typeof swipes[id] !== 'string') swipes[id] = mes;
    swipe_info[id] = { ...swipe_info[id], send_date, gen_started, gen_finished, extra };
    return { ...row, swipe_id: id, swipes, swipe_info };
}

export function selectSwipe(row: Row, id: number, greeting: boolean): Row {
    const saved = syncSwipe(row, greeting);
    const mes = saved.swipes[id];
    if (typeof mes !== 'string') throw new Error('Could not read this swipe.');
    const info = saved.swipe_info[id];
    return {
        ...saved,
        swipe_id: id,
        mes,
        send_date: info?.send_date ?? row.send_date,
        gen_started: info?.gen_started,
        gen_finished: info?.gen_finished,
        extra: info?.extra ?? {},
    };
}
