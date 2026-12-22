// Keep the same fixes (including comments) until Oxlint's type-aware rule can replace this one.
import { builtinRules } from 'eslint/use-at-your-own-risk';

export default {
    meta: { name: 'legacy' },
    rules: { 'dot-notation': builtinRules.get('dot-notation') },
};
