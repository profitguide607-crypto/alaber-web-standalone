import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import PDFDocument from 'pdfkit';
import {visualRuns,textWidth} from '../dist/printing/rtl-text.js';
import {renderBusinessDocument} from '../dist/printing/business-document.js';

const sample={company:{name_ar:'شركة اختبار الطباعة العربية',name_en:'Print Test Company',
  address_line:'عنوان اختبار للتنسيق فقط',city:'مدينة الاختبار'},
  title:'فاتورة مبيعات',number:'TEST-RTL-42',
  metadata:[['رقم الفاتورة / الطلب','ABC-42 / 2026'],['العميل','عميل اختبار (فرع 2)'],['العملة','JOD']],
  lines:[{name:'صنف اختبار عربي مع SKU-42 وحجم 250 ml',quantity:'2',unit:'1,250.500 JOD',total:'2,501.000 JOD'}],
  totals:[['الصافي قبل الضريبة','2,501.000 JOD'],['الضريبة (15%)','375.150 JOD'],['الإجمالي','2,876.150 JOD']],
  notice:'نموذج اختبار للتحقق البصري فقط. لا يثبت معاملة أو دفعًا حقيقيًا.'};

test('Arabic runs preserve logical words and keep Latin references and decimals LTR',()=>{
 const source='فاتورة ABC-42 بمبلغ 1,250.500 USD';
 const runs=visualRuns(source);
 assert.ok(runs.some(r=>r.logical==='ABC-42'));
 assert.ok(runs.some(r=>r.display==='1,250.500' && r.level%2===0));
 assert.ok(runs.some(r=>r.display==='USD' && r.level%2===0));
 assert.ok(runs.some(r=>r.logical.includes('فاتورة')));
 assert.equal(runs.reduce((sum,r)=>sum+r.logical.length,0),source.length);
 const separator=visualRuns('رقم الفاتورة / الطلب').filter(r=>r.logical.includes('/'));
 assert.equal(separator.length,1);
 assert.equal(separator[0].level%2,1);
 assert.equal(separator[0].display.split('/').length,2);
 assert.ok(visualRuns('رقم ABC-42 / 2026').some(r=>r.display.includes('ABC-42')&&r.level%2===0));
 const doc=new PDFDocument();assert.ok(textWidth(doc,source,12)>0);doc.end();
});

test('shared renderer rejects absent company identity rather than inventing a name',()=>{
 assert.throws(()=>renderBusinessDocument({...sample,company:{name_ar:' ',name_en:''}}),/Company profile name/);
});

test('mixed Arabic and Latin invoice renders a real PDF with complete font fallback',async()=>{
 const pdf=await renderBusinessDocument({...sample,pageFormat:'a4'});
 assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
 const source=pdf.toString('latin1');
 assert.equal((source.match(/\/Type \/Page\b/g)||[]).length,1);
 assert.match(source,/\/FontFile2\b/);
 const compact=await renderBusinessDocument(sample);
 assert.equal((compact.toString('latin1').match(/\/Type \/Page\b/g)||[]).length,2);
 const out=process.env.QUALITY_EVIDENCE_DIR;
 if(out){writeFileSync(join(out,'mixed-rtl-invoice.pdf'),pdf);writeFileSync(join(out,'mixed-rtl-compact.pdf'),compact);}
});

test('long names and many invoice lines paginate with repeated headers without clipping',async()=>{
 const pdf=await renderBusinessDocument({...sample,number:'TEST-MULTIPAGE',
  totals:[['الصافي قبل الضريبة','250,100.000 JOD'],['الضريبة (15%)','37,515.000 JOD'],['الإجمالي','287,615.000 JOD']],
  lines:Array.from({length:100},(_,i)=>({...sample.lines[0],name:`الصنف التجريبي ${i+1} - وصف طويل متعدد الكلمات لفحص وضوح العربية وعدم قص البنود والأرقام SKU-${i+1}`}))});
 const pages=(pdf.toString('latin1').match(/\/Type \/Page\b/g)||[]).length;
 assert.ok(pages>=5,`Expected multiple actual pages, got ${pages}`);
 const out=process.env.QUALITY_EVIDENCE_DIR;if(out)writeFileSync(join(out,'server-multipage-invoice.pdf'),pdf);
});
