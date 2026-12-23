declare module 'droll' {
    const dice: import('#shared/macros/runtime.js').MacroInputs['droll'];
    export default dice;
}

declare module 'seedrandom' {
    const random: import('#shared/macros/runtime.js').MacroInputs['seedrandom'];
    export default random;
}
