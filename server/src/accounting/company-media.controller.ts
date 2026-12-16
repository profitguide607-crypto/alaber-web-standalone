import { Body, ConflictException, Controller, Param, Post, Req, UseGuards } from '@nestjs/common';
import { IsIn, IsInt, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { DatabaseService } from '../database.service';
import { AccountingService } from './accounting.service';

class CompanyMediaDto {
  @IsString() @MaxLength(160) fileName!:string;
  @IsIn(['image/png','image/jpeg','image/webp']) mimeType!:string;
  @IsInt() @Min(16) @Max(4194304) byteSize!:number;
  @IsString() @Matches(/^[A-Za-z0-9:_-]{1,120}$/) destinationId!:string;
}
@Controller('companies/:companyId/media/:purpose/upload-session')
@UseGuards(AccessTokenGuard)
export class CompanyMediaController {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService) {}
  @Post()
  async session(@Req() req:{userId:string}, @Param('companyId') company:string, @Param('purpose') purpose:string, @Body() body:CompanyMediaDto) {
    this.accounting.assertCompanyPermission(req.userId,company,'companies:manage');
    if (!['logo','bank','wallet'].includes(purpose) || !/^[A-Za-z0-9:_-]{1,120}$/.test(company)) throw new ConflictException('Invalid media scope');
    if (purpose==='logo') {
      if(body.destinationId!==company) throw new ConflictException('Invalid logo scope');
    } else {
      const table=purpose==='bank'?'bank_accounts':'wallet_accounts';
      if (!this.store.database.prepare(`SELECT 1 FROM ${table} WHERE id=? AND company_id=?`).get(body.destinationId,company)) throw new ConflictException('Company destination not found');
    }
    // No guessed upload URL: a separately approved storage signer must issue it.
    const provider=process.env.COMPANY_MEDIA_SESSION_PROVIDER_URL, token=process.env.COMPANY_MEDIA_SESSION_PROVIDER_TOKEN;
    const uploadOrigin=process.env.COMPANY_MEDIA_UPLOAD_ORIGIN, publicOrigin=process.env.COMPANY_MEDIA_PUBLIC_ORIGIN;
    if(!provider||!token||!uploadOrigin||!publicOrigin) throw new ConflictException('Company media signing provider is not configured');
    const storageKey=`company-media/${company}/${purpose}/${body.destinationId}/${randomUUID()}`;
    if(storageKey.length>255) throw new ConflictException('Media scope is too long');
    try {
      const signer=new URL(provider);
      if(signer.protocol!=='https:'||signer.username||signer.password||signer.search||signer.hash) throw new Error();
      const response=await fetch(signer,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
        body:JSON.stringify({storageKey,mimeType:body.mimeType,byteSize:body.byteSize,expiresInSeconds:600})});
      if(!response.ok) throw new Error();
      const length=response.headers.get('content-length');
      if(length&&Number(length)>8192) throw new Error();
      // Bound even chunked signer responses; never include their body in errors.
      const reader=response.body?.getReader();if(!reader) throw new Error();
      let text='', bytes=0;const decoder=new TextDecoder();
      try { for(;;){const next=await reader.read();if(next.done)break;bytes+=next.value.length;if(bytes>8192)throw new Error();text+=decoder.decode(next.value,{stream:true});}text+=decoder.decode(); }
      finally {await reader.cancel();}
      const session=JSON.parse(text) as Record<string,unknown>;
      const expires=Date.parse(String(session.expiresAt));
      if(session.method!=='PUT'||session.storageKey!==storageKey||!Number.isFinite(expires)||expires<=Date.now()||expires>Date.now()+600000
        ||session.maxBytes!==4194304) throw new Error();
      for(const [field,origin] of [['uploadUrl',uploadOrigin],['publicUrl',publicOrigin]] as const){
        const url=new URL(String(session[field]));
        if(url.protocol!=='https:'||url.origin!==new URL(origin).origin||url.username||url.password||url.hash||
          !decodeURIComponent(url.pathname).endsWith('/'+storageKey)||(field==='publicUrl'&&url.search)) throw new Error();
      }
      this.accounting.assertCompanyPermission(req.userId,company,'companies:manage');
      return {storageKey,method:'PUT',uploadUrl:session.uploadUrl,publicUrl:session.publicUrl,expiresAt:session.expiresAt,
        maxBytes:4194304,headers:{'content-type':body.mimeType}};
    } catch {throw new ConflictException('Company media signing provider is unavailable or returned an invalid scoped session');}
  }
}
