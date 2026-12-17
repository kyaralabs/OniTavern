// @agnai/sentencepiece-js ships untyped JavaScript, which the server check does not load.
declare module '@agnai/sentencepiece-js' {
    export class SentencePieceProcessor {
        /** Loads a model file from a path on disk. */
        load(url: string): Promise<void>;
        encodeIds(text: string): number[];
        encodePieces(text: string): string[];
        decodeIds(ids: number[]): string;
        loadVocabulary(url: string): void;
    }
}
