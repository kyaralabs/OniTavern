declare module 'droll' {
    const dice: import('#shared/macros/runtime.ts').MacroInputs['droll'];
    export default dice;
}

declare module 'seedrandom' {
    const random: import('#shared/macros/runtime.ts').MacroInputs['seedrandom'];
    export default random;
}
