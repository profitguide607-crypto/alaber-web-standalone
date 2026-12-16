import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';

type CurrencyRow={code:string;name_ar:string;name_en:string;minor_unit:number};
type Rate={numerator:number;denominator:number;effectiveAt:string};
@Injectable()
export class CurrencyService {
  private readonly isoCurrencyCodes=new Set<string>((Intl as unknown as {supportedValuesOf:(key:string)=>string[]}).supportedValuesOf('currency'));
  constructor(private readonly store:DatabaseService){}
  private get db(){return this.store.database;}

  baseCurrency(companyId:string){return this.company(companyId).functional_currency;}

  currencies(){
    return this.db.prepare('SELECT code,name_ar,name_en,minor_unit FROM currencies WHERE is_active=1 ORDER BY code').all();
  }

  /** Formats a stored amount using registered precision, never an assumed /100. */
  formatAmount(amountMinor:number,code:string):string {
    if(!Number.isSafeInteger(amountMinor)) throw new BadRequestException('Amount must be a safe integer');
    const digits=this.currency(code).minor_unit;
    return `${new Intl.NumberFormat('en',{minimumFractionDigits:digits,maximumFractionDigits:digits})
      .format(amountMinor/(10**digits))} ${code}`;
  }

  registerCurrency(userId:string,input:{code:string;nameAr:string;nameEn:string;minorUnit:number}){
    this.assertGlobalManage(userId);
    if(!this.isoCurrencyCodes.has(input.code)||!Number.isInteger(input.minorUnit)||input.minorUnit<0||input.minorUnit>4
      ||input.nameAr.trim().length<2||input.nameAr.length>100||input.nameEn.trim().length<2||input.nameEn.length>100)
      throw new BadRequestException('Currency requires an uppercase 3-letter code, names and a minor unit between 0 and 4');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('INSERT INTO currencies(code,name_ar,name_en,minor_unit) VALUES(?,?,?,?)')
        .run(input.code,input.nameAr.trim(),input.nameEn.trim(),input.minorUnit);
      this.audit(userId,'currency.created','currency',input.code,{code:input.code,nameAr:input.nameAr.trim(),nameEn:input.nameEn.trim(),minorUnit:input.minorUnit});
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');if(String(error).includes('UNIQUE'))throw new ConflictException('Currency code already exists');throw error;}
    return this.db.prepare('SELECT code,name_ar,name_en,minor_unit FROM currencies WHERE code=?').get(input.code);
  }

  updateCurrencyNames(userId:string,code:string,input:{nameAr:string;nameEn:string}){
    this.assertGlobalManage(userId);
    const before=this.currency(code);
    const ar=input.nameAr.trim(),en=input.nameEn.trim();
    if(ar.length<2||ar.length>100||en.length<2||en.length>100||/[\x00-\x1f\x7f]/.test(ar+en))
      throw new BadRequestException('Currency names must contain 2..100 characters without control characters');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('UPDATE currencies SET name_ar=?,name_en=? WHERE code=? AND is_active=1').run(ar,en,code);
      this.audit(userId,'currency.metadata_updated','currency',code,
        {before,after:{...before,name_ar:ar,name_en:en},precisionUnchanged:true});
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    return this.currency(code);
  }

  available(userId:string,companyId:string,asOf=new Date().toISOString()){
    this.assertRead(userId,companyId);
    const company=this.company(companyId);
    return this.db.prepare(`SELECT c.code,c.name_ar,c.name_en,c.minor_unit FROM currencies c WHERE c.is_active=1 AND
      (c.code=? OR EXISTS(SELECT 1 FROM company_exchange_rates r WHERE r.company_id=? AND r.currency_code=c.code
        AND r.base_currency=? AND r.valid_from<=?)) ORDER BY c.code`).all(company.functional_currency,companyId,company.functional_currency,asOf);
  }

  setRate(userId:string,companyId:string,input:{currency:string;numerator:number;denominator:number;validFrom?:string}){
    this.assertManage(userId,companyId);
    if(!Number.isSafeInteger(input.numerator)||input.numerator<=0||!Number.isSafeInteger(input.denominator)||input.denominator<=0)
      throw new BadRequestException('Exchange rate numerator and denominator must be positive safe integers');
    const company=this.company(companyId),currency=this.currency(input.currency);
    if(currency.code===company.functional_currency) throw new BadRequestException('The functional currency has an implicit 1:1 rate');
    const effective=this.timestamp(input.validFrom??new Date().toISOString());
    const gcd=this.gcd(BigInt(input.numerator),BigInt(input.denominator));
    const numerator=Number(BigInt(input.numerator)/gcd),denominator=Number(BigInt(input.denominator)/gcd);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare(`INSERT INTO company_exchange_rates(company_id,currency_code,base_currency,rate_numerator,rate_denominator,valid_from,created_by)
        VALUES(?,?,?,?,?,?,?)`).run(companyId,currency.code,company.functional_currency,numerator,denominator,effective,userId);
      this.audit(userId,'currency.rate_created','company_exchange_rate',`${companyId}:${currency.code}:${effective}`,
        {companyId,currency:currency.code,baseCurrency:company.functional_currency,numerator,denominator,effectiveAt:effective});
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');if(String(error).includes('UNIQUE')) throw new ConflictException('An exchange rate already exists at this effective time');throw error;}
    return {companyId,currency:currency.code,baseCurrency:company.functional_currency,numerator,denominator,effectiveAt:effective};
  }

  quote(userId:string,companyId:string,fromCode:string,toCode:string,amountMinor:number,asOf=new Date().toISOString()){
    this.assertRead(userId,companyId);
    return this.convert(companyId,fromCode,toCode,amountMinor,asOf);
  }

  convert(companyId:string,fromCode:string,toCode:string,amountMinor:number,asOf=new Date().toISOString()){
    if(!Number.isSafeInteger(amountMinor)||amountMinor<0) throw new BadRequestException('Amount must be a non-negative safe integer in minor units');
    const at=this.timestamp(asOf),company=this.company(companyId);
    const from=this.currency(fromCode),to=this.currency(toCode);
    const source=this.rate(companyId,company.functional_currency,from.code,at);
    const target=this.rate(companyId,company.functional_currency,to.code,at);
    const factorNumerator=BigInt(source.numerator)*BigInt(target.denominator)*10n**BigInt(to.minor_unit);
    const factorDenominator=BigInt(source.denominator)*BigInt(target.numerator)*10n**BigInt(from.minor_unit);
    const factorGcd=this.gcd(factorNumerator,factorDenominator);
    const numerator=factorNumerator/factorGcd,denominator=factorDenominator/factorGcd;
    if(numerator>BigInt(Number.MAX_SAFE_INTEGER)||denominator>BigInt(Number.MAX_SAFE_INTEGER))throw new BadRequestException('Exact exchange factor exceeds supported persistence range');
    const converted=(BigInt(amountMinor)*numerator+denominator/2n)/denominator;
    if(converted>BigInt(Number.MAX_SAFE_INTEGER)) throw new BadRequestException('Converted amount exceeds supported integer range');
    return {companyId,baseCurrency:company.functional_currency,fromCurrency:from.code,toCurrency:to.code,
      fromAmountMinor:amountMinor,toAmountMinor:Number(converted),rateNumerator:Number(numerator),rateDenominator:Number(denominator),
      sourceRate:{numerator:source.numerator,denominator:source.denominator,effectiveAt:source.effectiveAt},
      targetRate:{numerator:target.numerator,denominator:target.denominator,effectiveAt:target.effectiveAt},effectiveAt:at,
      rounding:'nearest_minor_unit_half_up'};
  }

  private rate(companyId:string,base:string,code:string,at:string):Rate{
    if(code===base)return {numerator:1,denominator:1,effectiveAt:at};
    const row=this.db.prepare(`SELECT rate_numerator AS numerator,rate_denominator AS denominator,valid_from AS effectiveAt
      FROM company_exchange_rates WHERE company_id=? AND currency_code=? AND base_currency=? AND valid_from<=?
      ORDER BY valid_from DESC LIMIT 1`).get(companyId,code,base,at) as Rate|undefined;
    if(!row) throw new ConflictException(`No exchange rate for ${code} at ${at}`);
    return row;
  }
  private company(id:string){
    const row=this.db.prepare('SELECT functional_currency FROM companies WHERE id=? AND is_active=1').get(id) as
      {functional_currency:string|null}|undefined;
    if(!row)throw new NotFoundException('Active company not found');
    if(!row.functional_currency)throw new ConflictException('Company functional currency is not configured');
    this.currency(row.functional_currency);return {functional_currency:row.functional_currency};
  }
  private currency(code:string){
    const row=this.db.prepare('SELECT code,name_ar,name_en,minor_unit FROM currencies WHERE code=? AND is_active=1').get(code) as CurrencyRow|undefined;
    if(!row)throw new NotFoundException(`Active currency ${code} not found`);return row;
  }
  private assertRead(userId:string,companyId:string){
    if(!userId||!this.db.prepare(`SELECT 1 FROM user_company_access a JOIN companies c ON c.id=a.company_id
      JOIN users u ON u.id=a.user_id AND u.status='active'
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id JOIN role_permissions rp ON rp.role_id=ur.role_id
      JOIN permissions p ON p.id=rp.permission_id WHERE a.user_id=? AND c.id=? AND c.is_active=1
      AND p.code='accounting:read' LIMIT 1`).get(userId,companyId))
      throw new ForbiddenException('Company access and accounting:read permission required');
  }
  private assertManage(userId:string,companyId:string){
    if(!this.db.prepare(`SELECT 1 FROM user_company_access a JOIN companies c ON c.id=a.company_id
      JOIN users u ON u.id=a.user_id AND u.status='active'
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id JOIN role_permissions rp ON rp.role_id=ur.role_id
      JOIN permissions p ON p.id=rp.permission_id WHERE a.user_id=? AND c.id=? AND c.is_active=1
      AND p.code='companies:manage' LIMIT 1`).get(userId,companyId))
      throw new ForbiddenException('Company access and companies:manage permission required');
  }
  private assertGlobalManage(userId:string){
    const row=this.db.prepare(`SELECT count(DISTINCT c.id) AS total,
      count(DISTINCT CASE WHEN p.id IS NOT NULL THEN c.id END) AS granted
      FROM companies c LEFT JOIN user_company_access a ON a.company_id=c.id AND a.user_id=?
      LEFT JOIN users u ON u.id=a.user_id AND u.status='active'
      LEFT JOIN user_company_roles ur ON ur.user_id=u.id AND ur.company_id=c.id
      LEFT JOIN role_permissions rp ON rp.role_id=ur.role_id
      LEFT JOIN permissions p ON p.id=rp.permission_id AND p.code='users:manage' WHERE c.is_active=1`).get(userId) as
      {total:number;granted:number};
    if(!row.total||row.granted!==row.total)
      throw new ForbiddenException('users:manage permission is required in every active company for the global currency catalog');
  }
  private timestamp(value:string){
    const parsed=new Date(value);if(!Number.isFinite(parsed.getTime()))throw new BadRequestException('Valid ISO timestamp is required');
    return parsed.toISOString();
  }
  private gcd(a:bigint,b:bigint):bigint{while(b){[a,b]=[b,a%b];}return a||1n;}
  private audit(actor:string,action:string,type:string,id:string,metadata:Record<string,unknown>){
    this.db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)`)
      .run(randomUUID(),actor,action,type,id,JSON.stringify(metadata));
  }
}
