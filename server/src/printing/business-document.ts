import PDFDocument from 'pdfkit';
import { BadRequestException } from '@nestjs/common';
import { drawText, drawLine, wrapText, textWidth } from './rtl-text';

// Presentation only: amounts and lines are supplied by the existing invoice
// services. This renderer never creates, changes, or posts financial records.
export type PrintDocument={
  company:Record<string,unknown>;title:string;number:string;
  metadata:Array<[string,string]>;
  lines:Array<{name:string;quantity:string;unit:string;total:string}>;
  totals:Array<[string,string]>;notice:string;
  headline?:{label:string;value:string};
  pageFormat?:'a5'|'a4';
};
const TITLE='#16466B',INK='#292929',MUTED='#989898',BORDER='#E7E7E7';
const CARD='#D5D5D5',AMOUNT='#DD1238';

export function renderBusinessDocument(input:PrintDocument):Promise<Buffer> {
  const companyName=[input.company.name_ar,input.company.name_en]
    .find(v=>typeof v==='string'&&v.trim())?.toString().trim();
  if(!companyName)throw new BadRequestException('Company profile name is required before printing');
  if(input.lines.length>10000)throw new BadRequestException('Too many invoice lines to print');
  return new Promise((resolve,reject)=>{
    const compact=input.pageFormat!=='a4';
    const pageWidth=compact?419.53:595.28;
    const pageHeight=input.pageFormat==='a4'?841.89:595.28;
    const LEFT=20,RIGHT=pageWidth-20,WIDTH=RIGHT-LEFT,TOP=26,BOTTOM=pageHeight-40;
    const scale=WIDTH/380;
    const cells=[{x:LEFT,w:80*scale},{x:LEFT+80*scale,w:70*scale},
      {x:LEFT+150*scale,w:42*scale},{x:LEFT+192*scale,w:188*scale}];
    const doc=new PDFDocument({size:[pageWidth,pageHeight],margin:20,bufferPages:true,
      info:{Title:`${input.title} ${input.number}`,Author:companyName}});
    const chunks:Buffer[]=[];doc.on('data',(chunk:Buffer)=>chunks.push(chunk));doc.on('error',reject);
    doc.on('end',()=>resolve(Buffer.concat(chunks)));
    try {
      let y=TOP;
      const rule=()=>{doc.strokeColor(BORDER).lineWidth(0.7).moveTo(LEFT,y).lineTo(RIGHT,y).stroke();y+=10;};
      function header(continuation=false){
        y=TOP;
        const logo=String(input.company.logo_url??'');
        if(!continuation&&/^data:image\/(png|jpeg);base64,/.test(logo)&&logo.length<1500000){
          try {doc.image(Buffer.from(logo.slice(logo.indexOf(',')+1),'base64'),
            LEFT+(WIDTH-142)/2,y,{fit:[142,65],align:'center',valign:'center'});y+=74;}
          catch {/* Invalid stored optional logo never changes the company name. */}
        }
        y+=drawText(doc,companyName!,LEFT,y,WIDTH,continuation?12:18,'center',INK,true)+4;
        if(!continuation){
          const address=[input.company.address_line,input.company.city,input.company.country_code]
            .filter(v=>typeof v==='string'&&v.trim()).join(' - ');
          if(address)y+=drawText(doc,address,LEFT,y,WIDTH,10,'center',INK,true)+4;
          y+=12;
          y+=drawText(doc,input.title,LEFT,y,WIDTH,24,'center',TITLE,true)+16;
        }else{
          y+=drawText(doc,`${input.title} - ${input.number}`,LEFT,y,WIDTH,10,'center',INK)+6;
          rule();
        }
      }
      function amountCard(){
        const amount=input.headline??input.totals.find(([label])=>label==='الإجمالي');
        if(!amount)return;
        const caption=Array.isArray(amount)?amount[0]:amount.label;
        const value=Array.isArray(amount)?amount[1]:amount.value;
        const captionWidth=textWidth(doc,caption,17),valueWidth=textWidth(doc,value,25,true);
        const inline=captionWidth+valueWidth+12<=WIDTH-30;
        const h=inline?70:wrapText(doc,value,WIDTH-30,25,true).length*25*1.65+38;
        ensure(h+16);
        doc.save().roundedRect(LEFT,y,WIDTH,h,14).fill(CARD).restore();
        if(inline){
          const start=LEFT+(WIDTH-captionWidth-valueWidth-12)/2;
          drawLine(doc,caption,start,y+24,captionWidth,17,'left',INK);
          drawLine(doc,value,start+captionWidth+12,y+17,valueWidth,25,'left',AMOUNT,true);
        }else{
          drawText(doc,caption,LEFT+15,y+10,WIDTH-30,12,'center',INK);
          drawText(doc,value,LEFT+15,y+28,WIDTH-30,25,'center',AMOUNT,true);
        }
        y+=h+18;
      }
      function tableHeader(){
        doc.save().roundedRect(LEFT,y,WIDTH,30,4).fill(CARD).restore();
        ['الإجمالي','سعر الوحدة','الكمية','الصنف'].forEach((text,i)=>drawLine(doc,text,cells[i].x+5,y+7,cells[i].w-10,11,'right',INK));
        y+=38;
      }
      function newPage(withTable=false){doc.addPage();header(true);if(withTable)tableHeader();}
      function ensure(height:number,withTable=false){if(y+height>BOTTOM)newPage(withTable);}
      function pair(label:string,value:string,large=false){
        const size=large?(compact?15:17):(compact?14:16),labelWidth=WIDTH*0.44,valueWidth=WIDTH-labelWidth-12;
        const labels=wrapText(doc,label,labelWidth,size,true),values=wrapText(doc,value,valueWidth,size,true);
        const total=Math.max(labels.length,values.length);
        let offset=0;
        while(offset<total){
          ensure(compact?38:48);
          const count=Math.max(1,Math.min(total-offset,Math.floor((BOTTOM-y-20)/(size*1.65))));
          const height=Math.max(compact?32:46,count*size*1.65+(compact?12:22));
          labels.slice(offset,offset+count).forEach((text,i)=>
            drawLine(doc,text,RIGHT-labelWidth,y+(compact?6:11)+i*size*1.65,labelWidth,size,'right',MUTED,true));
          values.slice(offset,offset+count).forEach((text,i)=>
            drawLine(doc,text,LEFT,y+(compact?6:11)+i*size*1.65,valueWidth,size,'left',INK,true));
          y+=height;offset+=count;rule();
        }
      }
      header();
      amountCard();
      for(const [label,value] of input.metadata)pair(label,value);
      y+=6;if(input.lines.length){ensure(60);tableHeader();}
      input.lines.forEach((line,index)=>{
        const values=[line.total,line.unit,line.quantity,line.name];
        const wrapped=values.map((value,i)=>wrapText(doc,value,cells[i].w-10,11));
        const maxLines=Math.max(...wrapped.map(v=>v.length));
        // Split unusually long descriptions across pages rather than clipping
        // names or allowing a single row to overrun the footer.
        const desired=Math.max(36,maxLines*19+14);
        if(y+desired>BOTTOM && desired<BOTTOM-160)newPage(true);
        let offset=0;
        while(offset<maxLines){
          if(y+36>BOTTOM)newPage(true);
          const count=Math.max(1,Math.min(maxLines-offset,Math.floor((BOTTOM-y-14)/19)));
          const height=Math.max(36,count*19+14);
          if(index%2===0)doc.save().rect(LEFT,y,WIDTH,height).fill('#FFFFFF').restore();
          wrapped.forEach((lines,i)=>lines.slice(offset,offset+count).forEach((text,n)=>
            drawLine(doc,text,cells[i].x+5,y+6+n*19,cells[i].w-10,11,'right',INK)));
          y+=height;offset+=count;
        }
      });
      y+=10;ensure(40);rule();
      const totalsHeight=input.totals.reduce((sum,[label,value],index)=>{
        const size=index===input.totals.length-1?15:11;
        return sum+Math.max(wrapText(doc,label,200,size).length,wrapText(doc,value,280,size).length)*size*1.65+10;
      },0);
      if(totalsHeight<500)ensure(totalsHeight+16);
      input.totals.forEach(([label,value],index)=>pair(label,value,index===input.totals.length-1));
      y+=12;
      const noticeLines=wrapText(doc,input.notice,WIDTH,10);
      for(const text of noticeLines){ensure(20);drawLine(doc,text,LEFT,y,WIDTH,10,'right',MUTED);y+=18;}
      const range=doc.bufferedPageRange();
      for(let i=range.start;i<range.start+range.count;i++){
        doc.switchToPage(i);
        drawLine(doc,`${i+1} / ${range.count}`,LEFT,pageHeight-24,WIDTH,9,'center',MUTED);
      }
      doc.end();
    }catch(error){doc.end();reject(error);}
  });
}
