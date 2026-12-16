import { Injectable,BadRequestException,ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ChatActor,ChatRecords } from './chat-records';
import { ChatEngineService } from './chat-engine.service';
import { ChatLocalFeatures } from './chat-local-features';
export type StoreKnowledge={currency?:string;city?:string;shippingInside?:string;shippingOutside?:string;deliveryInside?:string;deliveryOutside?:string;paymentMethods?:string[];location?:string;hours?:string;returnsPolicy?:string;appUrl?:string};
export function localFaq(settings:StoreKnowledge,query:string,product:Record<string,unknown>={}){
 const q=query.normalize('NFKC').toLowerCase().replace(/[أإآ]/g,'ا'),v=(key:keyof StoreKnowledge)=>{const x=settings[key];return Array.isArray(x)?x.join('، '):typeof x==='string'&&x.trim()?x:'غير محدد في إعدادات المتجر';};
 let answer='اسأل عن المنتج أو الشحن أو الدفع أو الاسترجاع؛ المعلومات من إعدادات هذا المتجر فقط.';
 if(/سعر|بكم|كم السعر|price/.test(q))answer=`السعر من بطاقة المنتج${settings.currency?' بـ '+v('currency'):''}، والإجمالي النهائي من السلة بعد رسوم الشحن المعتمدة. تحب أساعدك تراجع الطلب؟`;
 else if(/متوفر|موجود|stock|available/.test(q)){const stock=product.available_quantity;answer=typeof stock==='number'&&Number.isFinite(stock)?stock>0?`متوفر حسب آخر قراءة: ${stock}. لا يتم الحجز إلا من مسار الطلب المعتمد.`:'الكمية المتاحة حاليًا صفر؛ راجع المتجر للبدائل.':'التوفر غير مؤكد من البيانات الحالية. افتح بطاقة المنتج أو اسأل خدمة العملاء؛ لن أختلق كمية محدودة.';}
 else if(/خصم|عرض|تخفيض|discount/.test(q))answer=product.approved_discount===true?'يوجد عرض منشور لهذا المنتج؛ راجع السعر النهائي وشروطه في البطاقة والسلة.':'لا يوجد خصم مؤكد في البيانات المتاحة. أعرض لك العروض المعتمدة فقط، دون وعد بخصم أو شحن مجاني غير مسجل.';
 else if(/شحن|توصيل|متى يوصل|shipping/.test(q))answer=`داخل ${v('city')}: ${v('shippingInside')} خلال ${v('deliveryInside')}، وخارجها: ${v('shippingOutside')} خلال ${v('deliveryOutside')}. المعلومات إرشادية؛ الرسم النهائي من فئة الشحن المعتمدة في الطلب.`;
 else if(/دفع|ادفع|سداد|payment/.test(q))answer=`طرق الدفع المنشورة: ${v('paymentMethods')}. إثبات التحويل يحتاج مراجعة؛ الكلام في الدردشة لا يؤكد السداد.`;
 else if(/مكان|موقع|عنوان المتجر|location/.test(q))answer=`موقع المتجر: ${v('location')}.`;
 else if(/دوام|ساعات|مفتوح|hours/.test(q))answer=`أوقات الدوام: ${v('hours')}.`;
 else if(/استرجاع|ارجاع|استبدال|return/.test(q))answer=`سياسة الاسترجاع: ${v('returnsPolicy')}.`;
 else if(/رابط|تطبيق|app/.test(q))answer=`رابط التطبيق: ${v('appUrl')}.`;
 if(product.name||product.name_ar)answer=`${String(product.name_ar??product.name)}: ${answer}`;
 return {answer,source:'local_store_settings',reserved:false,payment_confirmed:false,requires_explicit_checkout:true};
}
@Injectable()
export class ChatSmartLocal {
 constructor(private readonly r:ChatRecords,private readonly engine:ChatEngineService,private readonly features:ChatLocalFeatures){}
 settings(a:ChatActor,input?:StoreKnowledge){this.r.scope(a);if(input){this.r.manager(a);const keys=['currency','city','shippingInside','shippingOutside','deliveryInside','deliveryOutside','paymentMethods','location','hours','returnsPolicy','appUrl'];if(Object.keys(input).some(k=>!keys.includes(k))||JSON.stringify(input).length>12000)throw new BadRequestException();for(const [key,val] of Object.entries(input))if(key==='paymentMethods'? !Array.isArray(val)||val.length>20||val.some(x=>typeof x!=='string'||x.length>200):typeof val!=='string'||val.length>1000)throw new BadRequestException();this.r.db.prepare('INSERT INTO chat_store_faq(company_id,settings_json,updated_by,updated_at) VALUES(?,?,?,?) ON CONFLICT(company_id) DO UPDATE SET settings_json=excluded.settings_json,updated_by=excluded.updated_by,updated_at=excluded.updated_at').run(a.company,JSON.stringify(input),a.user,Date.now());}
 const row=this.r.db.prepare('SELECT settings_json FROM chat_store_faq WHERE company_id=?').get(a.company) as {settings_json:string}|undefined;return row?JSON.parse(row.settings_json) as StoreKnowledge:{};}
 faq(a:ChatActor,query:string){return localFaq(this.settings(a),this.r.text(query,2000));}
 replies(a:ChatActor,room:string){const rows=this.engine.messages(a,room),last=rows.filter(m=>m.sender!==a.user).at(-1);const q=String(last?.body??'');const dialect=/اشتي|وين|ابغى|ابي|شلون/.test(q);const answer=this.faq(a,q||'طرق الدفع').answer;return {replies:[answer,dialect?'تمام، أراجع لك التفاصيل وأرد عليك بالمعلومة المعتمدة.':'شكرًا لتواصلك. سأراجع التفاصيل وأوافيك بالمعلومة المعتمدة.','تحب أحوّل المحادثة لمسؤول خدمة العملاء؟'],editable:true,auto_send:false};}
 summarize(a:ChatActor,room:string){const rows=this.engine.messages(a,room),questions=rows.filter(m=>m.sender_type==='customer'),text=questions.map(m=>String(m.body)).join(' '),last=questions.at(-1);const issues=/شكوى|مشكله|مشكلة|تاخير|متاخر|خطا|خطأ/.test(text);return {summary:`ماذا يريد: ${String(last?.body??'لا توجد رسالة عميل مرئية').slice(0,240)}\nهل دفع: ${/دفعت|حولت|سددت/.test(text)?'ذكر العميل ادعاء دفع؛ ليس تأكيدًا ماليًا.':'لم يُثبت السداد من هذا السجل.'}\nالمشكلة: ${issues?'ذُكرت مشكلة وتحتاج مراجعة بشرية.':'لا يمكن استنتاج حل مشكلة من المحادثة وحدها.'}`,suggestion:this.replies(a,room).replies[0],source:'visible_local_messages',requires_employee_send:true};}
 flow(a:ChatActor,room:string,text:string){this.r.member(a,room);const old=this.r.db.prepare('SELECT state_json FROM chat_flow_sessions WHERE company_id=? AND user_id=? AND room_id=?').get(a.company,a.user,room) as {state_json:string}|undefined;let state=old?JSON.parse(old.state_json):{step:'idle',values:{}};
 if(/مدير|شكوى|انسان|موظف/.test(text)){const agents=this.r.legacy.agents(a.user,a.company).filter(x=>x.id!==a.user);return {step:'human',message:agents.length?'اختر أحد ممثلي الخدمة المنشورين؛ لم يُنسخ سجل آخر تلقائيًا.':'لا يوجد مندوب منشور حاليًا. راجع إدارة الشركة.',agents};}
 if(/وين طلبي|تتبع|طلباتي/.test(text))return {step:'tracking',orders:this.memory(a,room).last_orders};
 if(/اشتي اشتري|اريد الطلب|أريد الطلب|اريد اشتري/.test(text))state={step:'size',values:{}};
 else if(state.step==='size'){state.values.size=text;state.step='address';}
 else if(state.step==='address'){state.values.address=text;state.step='payment';}
 else if(state.step==='payment'){state.values.payment_claim=text;state.step='review';}
 else if(state.step==='review')state.step='checkout';
 const prompts:Record<string,string>={idle:'اسأل عن المتجر أو ابدأ طلبًا للمراجعة.',size:'ما المقاس أو الخيار المطلوب؟',address:'أدخل العنوان للمراجعة دون إرساله لأي طرف آخر.',payment:'اختر طريقة الدفع المنشورة. لن يتم تحصيل مبلغ من الدردشة.',review:'راجع المقاس والعنوان وطريقة الدفع ثم افتح السلة للتأكيد الفعلي.',checkout:'التأكيد الفعلي في السلة ومسار الطلب المعتمد؛ لم ننشئ طلبًا أو دفعة هنا.'};
 this.r.db.prepare('INSERT INTO chat_flow_sessions(company_id,user_id,room_id,state_json) VALUES(?,?,?,?) ON CONFLICT(company_id,user_id,room_id) DO UPDATE SET state_json=excluded.state_json').run(a.company,a.user,room,JSON.stringify(state));return {...state,message:prompts[state.step],financial_write:false};}
 memory(a:ChatActor,room:string){const member=this.r.member(a,room) as unknown as {owner_id:string;kind:string};if(member.kind==='group')throw new ForbiddenException('No customer financial memory in groups');if(a.user!==member.owner_id)this.r.manager(a);const user=member.owner_id;const rows=this.r.db.prepare('SELECT id,order_number,status,currency,total_minor,created_at FROM orders WHERE company_id=? AND user_id=? ORDER BY created_at DESC LIMIT 3').all(a.company,user);const sums=this.r.db.prepare("SELECT currency,sum(total_minor) total_minor FROM orders WHERE company_id=? AND user_id=? AND status NOT IN('cancelled','returned') GROUP BY currency").all(a.company,user);return {last_orders:rows,totals_by_currency:sums,note:'قيم الطلبات ليست إثبات تحصيل؛ لا جمع لعملات مختلفة.',recommendation:'راجع المنتجات المطلوبة سابقًا وخياراتها المتاحة؛ لا نفترض مقاسًا أو منتجًا مكمّلًا دون بيانات.'};}
 ask(a:ChatActor,room:string,text:string,nonce:string){
  const member=this.r.member(a,room) as unknown as {owner_id:string};
  const context=this.r.db.prepare("SELECT 1 FROM chat_room_context WHERE room_id=? AND merchant_id=? AND conversation_type='assistant'").get(room,a.company);
  if(!context||member.owner_id!==a.user)throw new ForbiddenException();
  text=this.r.text(text,2000);nonce=this.r.text(nonce,80);
  const key=createHash('sha256').update(a.user+'\0'+nonce).digest('hex');
  return this.r.atomic(()=>{
   this.engine.send(a,room,{body:text,nonce:'ask-'+key});
   const prior=this.r.db.prepare('SELECT body FROM message_texts WHERE company_id=? AND room_id=? AND sender_id=? AND nonce=?').get(a.company,room,this.features.bot(a.company),'reply-'+key) as {body:string}|undefined;
   if(prior)return {answer:prior.body,archived:true,replayed:true};
   const flow=this.flow(a,room,text);
   const answer=flow.step!=='idle'?String(flow.message??this.faq(a,text).answer):this.faq(a,text).answer;
   this.features.appendAssistant(a,room,answer,'reply-'+key);
   return {answer,flow,archived:true,replayed:false};
  });
 }
}
