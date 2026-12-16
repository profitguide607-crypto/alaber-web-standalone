declare module 'bidi-js' {
 type Embedding = { levels: Uint8Array; paragraphs: { start: number; end: number; level: number }[] };
 export default function bidiFactory(): {
  getEmbeddingLevels(text: string, direction?: 'rtl' | 'ltr'): Embedding;
  getReorderedIndices(text: string, embedding: Embedding): number[];
  getMirroredCharactersMap(text: string, embedding: Embedding): Map<number, string>;
 };
}
