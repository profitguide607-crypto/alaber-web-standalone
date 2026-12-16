import bidiFactory from 'bidi-js';
const bidi = bidiFactory();
const features: ('kern' | 'liga' | 'rlig' | 'calt')[] = ['kern', 'liga', 'rlig', 'calt'];

/** Shape Arabic as complete directional runs; never reverse strings or digits. */
export function chatPdfText(doc: PDFKit.PDFDocument, input: string, size = 11) {
 doc.fontSize(size);
 const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
 function line(text: string) {
  const height = doc.currentLineHeight(true);
  if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
  const embedding = bidi.getEmbeddingLevels(text, 'rtl');
  const mirrored = bidi.getMirroredCharactersMap(text, embedding);
  const indices = bidi.getReorderedIndices(text, embedding);
  const runs: { text: string; level: number }[] = [], runAt: number[] = [];
  for (let i = 0; i < text.length; i++) {
   let run = runs.at(-1);
   if (!run || run.level !== embedding.levels[i]) { run = { text: '', level: embedding.levels[i] }; runs.push(run); }
   run.text += mirrored.get(i) ?? text[i]; runAt[i] = runs.length - 1;
  }
  const visual = [...new Set(indices.map(i => runAt[i]))].map(i => runs[i]);
  const widths = visual.map(r => doc.widthOfString(r.text, { features }));
  let x = doc.page.width - doc.page.margins.right - widths.reduce((a, b) => a + b, 0);
  const y = doc.y;
  for (let i = 0; i < visual.length; i++) {
   doc.text(visual[i].text, x, y, { lineBreak: false, features }); x += widths[i];
  }
  doc.x = doc.page.margins.left; doc.y = y + height;
 }
 for (const paragraph of input.split(/\r?\n/)) {
  let current = '';
  for (const word of paragraph.split(/\s+/).filter(Boolean)) {
   const candidate = current ? current + ' ' + word : word;
   if (doc.widthOfString(candidate, { features }) <= width) { current = candidate; continue; }
   if (current) { line(current); current = ''; }
   for (const letter of word) {
    if (current && doc.widthOfString(current + letter, { features }) > width) { line(current); current = ''; }
    current += letter;
   }
  }
  line(current);
 }
 return doc;
}
