import { runRegexScript, type RegexScript, type RegexTrace } from '#shared/regex.ts';

type Part = { kind: 'text' | 'match' | 'added' | 'kept'; text: string };

function describe(input: string, { matches }: RegexTrace) {
    const parts: Part[] = [];
    function append(kind: Part['kind'], text: string) {
        if (text) parts.push({ kind, text });
    }

    let end = 0;
    let captured = 0;
    let added = 0;
    let removed = 0;
    for (const { index, match, replacement, captures } of matches) {
        append('text', input.slice(end, index));
        append('match', match);
        end = index + match.length;
        // A macro can change or consume a capture. Only mark text that survived
        // in the actual replacement.
        let start = 0;
        let kept = 0;
        for (const capture of captures) {
            if (!capture) continue;
            const at = replacement.indexOf(capture, start);
            if (at < 0) continue;
            append('added', replacement.slice(start, at));
            append('kept', capture);
            start = at + capture.length;
            kept += capture.length;
        }
        append('added', replacement.slice(start));
        kept = Math.min(kept, match.length);
        captured += match.length;
        added += replacement.length - kept;
        removed += match.length - kept;
    }
    append('text', input.slice(end));
    return { parts, captured, added, removed };
}

// The user selects the scripts to exercise independently of placement and depth.
// Run them in one isolated macro context so each step sees the preceding writes.
export function testRegex(scripts: RegexScript[], input: string) {
    let output = input;
    const total = { captured: 0, added: 0, removed: 0 };
    const steps = scripts.map((script) => {
        const before = output;
        const trace: RegexTrace = { matches: [] };
        let error = '';
        try {
            output = runRegexScript({ ...script, disabled: false }, before, { trace });
            if (!script.findRegex || trace.invalid) error = 'Invalid regular expression.';
        } catch (reason) {
            error = reason instanceof Error ? reason.message : String(reason);
            trace.matches = [];
        }
        const details = describe(before, trace);
        total.captured += details.captured;
        total.added += details.added;
        total.removed += details.removed;
        return { name: script.scriptName, error, output, ...details };
    });
    return { output, steps, total };
}
