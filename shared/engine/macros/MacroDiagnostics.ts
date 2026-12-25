import type { MacroCall } from './MacroCstWalker.ts';
import type { MacroDefinition } from './MacroRegistry.ts';
import type { ILexingError, IRecognitionException } from 'chevrotain';

export type MacroErrorContext = {
    macroName?: string;
    call?: MacroCall;
    def?: MacroDefinition;
};

/** Options for creating a macro runtime error. */
export type MacroRuntimeErrorOptions = MacroErrorContext & { message: string };

/** Options for logging macro warnings or errors. */
export type MacroLogOptions = MacroErrorContext & { message: string; error?: unknown };

export type MacroRuntimeError = Error & {
    isMacroRuntimeError: true;
    macroName: string;
    macroRange: MacroCall['range'] | null;
    macroCall?: MacroCall;
    macroDefinition?: MacroDefinition;
};

/**
 * Creates an error representing a runtime macro invocation problem (such as
 * arity or type mismatches). These errors are intended to be caught by the
 * MacroEngine, which will log them as runtime warnings and leave the macro
 * raw in the evaluated text.
 */
export function createMacroRuntimeError({
    message,
    call,
    def,
    macroName,
}: MacroRuntimeErrorOptions): MacroRuntimeError {
    return Object.assign(new Error(message), {
        name: 'MacroRuntimeError',
        isMacroRuntimeError: true as const,
        macroName: inferMacroName(call, def, macroName),
        macroRange: call?.range || null,
        ...(call && { macroCall: call }),
        ...(def && { macroDefinition: def }),
    });
}

/**
 * Logs a macro runtime warning with consistent, helpful context. These
 * correspond to issues in how a macro was written in the text (e.g. invalid
 * arguments), not bugs in macro definitions or the engine itself.
 */
export function logMacroRuntimeWarning({ message, call, def, macroName, error }: MacroLogOptions) {
    const payload = buildMacroPayload({ call, def, macroName, error });
    console.warn('[Macro] Warning:', message, payload);
}

/**
 * Logs an internal macro error (definition or engine bug) with a consistent
 * schema. These are surfaced as red errors in the console.
 */
export function logMacroInternalError({ message, call, macroName, error }: MacroLogOptions) {
    const payload = buildMacroPayload({ call, def: undefined, macroName, error });
    console.error('[Macro] Error:', message, payload);
}

/** Logs a warning during macro registration. */
export function logMacroRegisterWarning({
    message,
    macroName,
    error = undefined,
}: {
    message: string;
    macroName?: string;
    error?: unknown;
}) {
    const payload = buildMacroPayload({ macroName, error });
    console.warn('[Macro] Warning:', message, payload);
}

/**
 * Logs an error during macro registration. Used when registration fails
 * and the macro will not be available.
 */
export function logMacroRegisterError({
    message,
    macroName,
    error = undefined,
}: {
    message: string;
    macroName?: string;
    error?: unknown;
}) {
    const payload = buildMacroPayload({ macroName, error });
    console.error('[Macro] Registration Error:', message, payload);
}

/** Logs a macro error with a consistent schema. */
export function logMacroGeneralError({ message, error }: { message: string; error?: unknown }) {
    console.error('[Macro] Error:', message, error);
}

/**
 * Logs lexer/parser syntax warnings for the macro engine with a compact,
 * human-readable payload.
 */
export function logMacroSyntaxWarning({
    phase,
    input,
    errors,
}:
    | { phase: 'lexing'; input: string; errors: ILexingError[] }
    | { phase: 'parsing'; input: string; errors: IRecognitionException[] }) {
    if (!errors || errors.length === 0) {
        return;
    }

    // Chevrotain uses -1 when a token has no location, such as the end of the input.
    const known = (value: number | undefined) => (value !== undefined && value >= 0 ? value : null);
    const issues = errors.map((err) => {
        // Lexer errors carry the source position directly. Parser errors carry it on the offending token.
        const token = 'token' in err ? err.token : undefined;
        const startOffset = known(token?.startOffset);
        const endOffset = known(token?.endOffset);

        return {
            message: err.message,
            line: known('line' in err ? err.line : undefined) ?? known(token?.startLine),
            column: known('column' in err ? err.column : undefined) ?? known(token?.startColumn),
            length:
                known('length' in err ? err.length : undefined) ??
                (startOffset !== null && endOffset !== null ? endOffset - startOffset + 1 : null),
        };
    });

    const label = phase === 'lexing' ? 'Lexing' : 'Parsing';

    const payload = {
        phase,
        count: issues.length,
        issues,
        input,
    };

    console.warn('[Macro] Warning:', `${label} errors detected`, payload);
}

/** Builds a structured payload for macro logging. */
function buildMacroPayload({ call, def, macroName, error }: MacroErrorContext & { error?: unknown }) {
    const inferredName = inferMacroName(call, def, macroName);

    const payload: Record<string, unknown> = {
        macroName: inferredName,
    };

    if (call && call.range) payload.range = call.range;
    if (call && typeof call.rawInner === 'string') payload.raw = call.rawInner;
    if (call) payload.call = call;
    if (def) payload.def = def;
    if (error) payload.error = error;

    return payload;
}

/** Infers the most appropriate macro name from the available context. */
function inferMacroName(call?: MacroCall, def?: MacroDefinition, explicit?: string): string {
    if (typeof explicit === 'string' && explicit.trim()) {
        return explicit.trim();
    }
    if (call && typeof call.name === 'string' && call.name.trim()) {
        return call.name.trim();
    }
    if (def && typeof def.name === 'string' && def.name.trim()) {
        return def.name.trim();
    }
    return 'unknown';
}
