import { BadRequestException } from '@nestjs/common';

export type StorefrontCard = { id:string; title:string; subtitle:string; categoryId:string; image:string };
export type StorefrontSettings = { title:string; subtitle:string; announcement:string; primary:string; accent:string; motion:boolean; cards:StorefrontCard[]; loginImages:string[] };
const invalid = ():never => { throw new BadRequestException('storefront_settings_invalid'); };
function object(value:unknown, keys:string[]):Record<string,unknown> {
 if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(k=>!keys.includes(k))) return invalid();
 return value as Record<string,unknown>;
}
function text(value:unknown,max:number):string {
 if(typeof value!=='string'||value.length>max||/[\x00-\x08\x0B-\x1F\x7F\u202A-\u202E\u2066-\u2069]/.test(value)) return invalid();
 return value.trim();
}
function image(value:unknown):string {
 const raw=text(value??'',2048);if(!raw)return '';
 try {const u=new URL(raw);
  if(u.protocol!=='https:'||!u.hostname||u.username||u.password||u.search||u.hash) return invalid();
  return raw;
 }catch{return invalid();}
}
export function parseStorefrontSettings(input:unknown):StorefrontSettings {
 const row=object(input,['title','subtitle','announcement','primary','accent','motion','cards','loginImages']);
 const color=(key:string,def:string)=>{const v=row[key]??def;if(typeof v!=='string'||!/^#[0-9A-Fa-f]{6}$/.test(v))return invalid();return v.toUpperCase();};
 const cards=row.cards??[],images=row.loginImages??[];
 if(!Array.isArray(cards)||cards.length>12||!Array.isArray(images)||images.length>4||
  (row.motion!==undefined&&typeof row.motion!=='boolean')) return invalid();
 const ids=new Set<string>();
 const result:StorefrontSettings={title:text(row.title??'',120),subtitle:text(row.subtitle??'',240),
  announcement:text(row.announcement??'',240),primary:color('primary','#194C70'),accent:color('accent','#E3BD44'),motion:(row.motion??true) as boolean,
  cards:cards.map(value=>{const c=object(value,['id','title','subtitle','categoryId','image']);
   const id=text(c.id,80),title=text(c.title,120);if(!/^[A-Za-z0-9_-]{1,80}$/.test(id)||ids.has(id)||!title)return invalid();ids.add(id);
   return {id,title,subtitle:text(c.subtitle??'',240),categoryId:text(c.categoryId??'',80),image:image(c.image)};
  }),loginImages:images.map(image)};
 if(Buffer.byteLength(JSON.stringify(result),'utf8')>50000)return invalid();
 return result;
}
