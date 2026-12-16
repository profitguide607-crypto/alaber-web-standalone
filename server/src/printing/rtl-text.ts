import PDFDocument from 'pdfkit';
import { join } from 'node:path';

const bidi = require('bidi-js')() as {
  getEmbeddingLevels(text:string,direction?:'rtl'|'ltr'):{levels:Uint8Array};
  getMirroredCharacter(char:string):string|null;
};
const ARABIC_FONT=join(__dirname,'../../assets/fonts/AlaberPrint-Regular.ttf');
const BOLD_FONT=join(__dirname,'../../assets/fonts/AlaberPrint-Bold.ttf');
const LATIN_FONT=join(__dirname,'../../assets/fonts/NotoSans-Regular.ttf');
const glyphFont = require('fontkit').openSync(ARABIC_FONT) as {hasGlyphForCodePoint(code:number):boolean};
const HAS_ARABIC=/[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]/u;
const FEATURES:Array<'rtla'>=['rtla'];
export type VisualRun={logical:string;display:string;level:number;arabic:boolean};

/** UAX #9 reorders directional runs; fontkit shapes each Arabic run once.
 * Explicit OpenType features bypass PDFKit's word-at-a-time layout cache, which
 * otherwise shapes Arabic words separately but leaves their order left-to-right.
 * Numbers and Latin references remain logical LTR runs, never reversed strings.
 */
export function visualRuns(text:string):VisualRun[] {
  if(!text) return [];
  const {levels}=bidi.getEmbeddingLevels(text,HAS_ARABIC.test(text)?'rtl':'ltr');
  const runs:VisualRun[]=[];
  for(let i=0;i<text.length;){
    const start=i,level=levels[i];
    const useArabic=(index:number)=>HAS_ARABIC.test(text[index]) ||
      (levels[index]%2===1 && glyphFont.hasGlyphForCodePoint(text.codePointAt(index)!));
    const arabic=useArabic(i);
    while(i<text.length&&levels[i]===level&&useArabic(i)===arabic)i++;
    const logical=text.slice(start,i);
    const display=(level%2===1&&!HAS_ARABIC.test(logical))
      ?Array.from(logical).reverse().map(c=>bidi.getMirroredCharacter(c)??c).join('')
      :logical;
    runs.push({logical,display,level,arabic});
  }
  const maximum=Math.max(...runs.map(r=>r.level));
  const odd=runs.map(r=>r.level).filter(l=>l%2===1);
  if(odd.length){
    for(let level=maximum;level>=Math.min(...odd);level--){
      for(let i=0;i<runs.length;){
        if(runs[i].level<level){i++;continue;}
        let end=i+1;while(end<runs.length&&runs[end].level>=level)end++;
        runs.splice(i,end-i,...runs.slice(i,end).reverse());i=end;
      }
    }
  }
  return runs;
}
function fontFor(run:VisualRun,bold=false){return bold?BOLD_FONT:run.arabic?ARABIC_FONT:LATIN_FONT;}
export function textWidth(doc:PDFKit.PDFDocument,text:string,size:number,bold=false):number {
  return visualRuns(text).reduce((sum,run)=>sum+doc.font(fontFor(run,bold)).fontSize(size)
    .widthOfString(run.display,{features:FEATURES}),0);
}
export function wrapText(doc:PDFKit.PDFDocument,text:string,width:number,size:number,bold=false):string[] {
  if(!(width>0))throw new Error('Print text requires positive width');
  const lines:string[]=[];
  const graphemes=new Intl.Segmenter('ar',{granularity:'grapheme'});
  for(const paragraph of String(text).split(/\r?\n/u)){
    let current='';
    for(const token of paragraph.trim().split(/\s+/u)){
      if(!token)continue;
      const candidate=current?`${current} ${token}`:token;
      if(textWidth(doc,candidate,size,bold)<=width){current=candidate;continue;}
      if(current){lines.push(current);current='';}
      if(textWidth(doc,token,size,bold)<=width){current=token;continue;}
      for(const {segment} of graphemes.segment(token)){
        if(current&&textWidth(doc,current+segment,size,bold)>width){lines.push(current);current='';}
        current+=segment;
      }
    }
    lines.push(current);
  }
  return lines.length?lines:[''];
}
export function drawLine(doc:PDFKit.PDFDocument,text:string,x:number,y:number,width:number,size:number,
  align:'left'|'right'|'center'='right',color='#171A24',bold=false):void {
  const runs=visualRuns(text),total=textWidth(doc,text,size,bold);
  let cursor=x+(align==='right'?Math.max(0,width-total):align==='center'?Math.max(0,(width-total)/2):0);
  for(const run of runs){
    const font=fontFor(run,bold);
    const advance=doc.font(font).fontSize(size).widthOfString(run.display,{features:FEATURES});
    if(run.display.trim())doc.fillColor(color).font(font).fontSize(size).text(run.display,cursor,y,
      {lineBreak:false,features:FEATURES});
    cursor+=advance;
  }
}
export function drawText(doc:PDFKit.PDFDocument,text:string,x:number,y:number,width:number,size:number,
  align:'left'|'right'|'center'='right',color='#171A24',bold=false):number {
  const lines=wrapText(doc,text,width,size,bold),height=size*1.65;
  lines.forEach((line,i)=>drawLine(doc,line,x,y+i*height,width,size,align,color,bold));
  return lines.length*height;
}
