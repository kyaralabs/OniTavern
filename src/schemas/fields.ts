import { z } from 'zod';

// Describe structured inputs. Report extras at their parent path, since a key
// itself can be user data. Use plain looseObject for deliberately open payloads.
export function fields<T extends Record<string, z.ZodType>>(shape: T) {
    return z.looseObject(shape).superRefine((input, ctx) => {
        if (Object.keys(input).some((key) => !Object.hasOwn(shape, key))) {
            ctx.addIssue({ code: 'unrecognized_keys', keys: [] });
        }
    });
}
