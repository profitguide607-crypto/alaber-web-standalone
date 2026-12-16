import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';

type CenterType='branch'|'department'|'project'|'other';
type CenterInput={code:string;nameAr:string;nameEn:string;centerType:CenterType;parentId?:string};
@Injectable()
export class CostCenterService {
  constructor(private readonly store:DatabaseService){}
  private get db(){return this.store.database;}

  list(userId:string,companyId:string){
    this.assertCompany(userId,companyId,'accounting:read');
    const scope=this.scopeFor(userId,companyId);
    const filter=scope===null?'':` AND c.id IN (${scope.map(()=>'?').join(',')})`;
    return this.db.prepare(`SELECT c.id,c.code,c.name_ar,c.name_en,c.center_type,c.parent_id,c.is_active,
      (SELECT count(*) FROM warehouses w WHERE w.cost_center_id=c.id) AS warehouses_count
      FROM cost_centers c WHERE c.company_id=?${filter} ORDER BY c.code`).all(companyId,...(scope??[]));
  }

  create(userId:string,companyId:string,input:CenterInput){
    this.assertCompany(userId,companyId,'companies:manage');
    this.assertCompanyWide(userId,companyId);
    if(!/^[A-Z0-9_-]{2,32}$/.test(input.code)||input.nameAr.trim().length<2||input.nameAr.length>120
      ||input.nameEn.trim().length<2||input.nameEn.length>120||!['branch','department','project','other'].includes(input.centerType))
      throw new BadRequestException('Invalid cost center code, names or type');
    if(input.parentId&&!this.db.prepare('SELECT 1 FROM cost_centers WHERE id=? AND company_id=? AND is_active=1').get(input.parentId,companyId))
      throw new NotFoundException('Active parent cost center not found in company');
    const id=`cc-${randomUUID()}`;
    this.transaction(()=>{
      try{this.db.prepare(`INSERT INTO cost_centers(id,company_id,code,name_ar,name_en,center_type,parent_id,created_by)
        VALUES(?,?,?,?,?,?,?,?)`).run(id,companyId,input.code,input.nameAr.trim(),input.nameEn.trim(),input.centerType,input.parentId??null,userId);}
      catch(error){if(String(error).includes('UNIQUE'))throw new ConflictException('Cost center code already exists in company');throw error;}
      this.audit(userId,'cost_center.created','cost_center',id,{companyId,code:input.code,centerType:input.centerType,parentId:input.parentId??null});
    });
    return this.db.prepare('SELECT id,company_id,code,name_ar,name_en,center_type,parent_id,is_active FROM cost_centers WHERE id=?').get(id);
  }

  assignWarehouse(userId:string,companyId:string,warehouseId:string,costCenterId:string|null){
    this.assertCompany(userId,companyId,'companies:manage');
    this.assertCompanyWide(userId,companyId);
    const warehouse=this.db.prepare('SELECT id,cost_center_id FROM warehouses WHERE id=? AND company_id=? AND is_active=1').get(warehouseId,companyId) as
      {id:string;cost_center_id:string|null}|undefined;
    if(!warehouse)throw new NotFoundException('Active warehouse not found in company');
    if(costCenterId&&!this.db.prepare(`SELECT 1 FROM cost_centers WHERE id=? AND company_id=? AND center_type='branch' AND is_active=1`).get(costCenterId,companyId))
      throw new BadRequestException('Warehouse can only be assigned to an active branch cost center in its company');
    this.transaction(()=>{
      this.db.prepare('UPDATE warehouses SET cost_center_id=? WHERE id=? AND company_id=?').run(costCenterId,warehouseId,companyId);
      this.audit(userId,'cost_center.warehouse_assigned','warehouse',warehouseId,{companyId,costCenterId,previousCostCenterId:warehouse.cost_center_id});
    });
    return {warehouseId,companyId,costCenterId};
  }

  grantAccess(actorId:string,companyId:string,centerId:string,targetUserId:string){
    this.assertCompany(actorId,companyId,'companies:manage');
    this.assertCompanyWide(actorId,companyId);
    const user=this.db.prepare(`SELECT 1 FROM users u JOIN user_company_access a ON a.user_id=u.id
      WHERE u.id=? AND u.status='active' AND a.company_id=?`).get(targetUserId,companyId);
    if(!user)throw new NotFoundException('Active company user not found');
    if(!this.db.prepare('SELECT 1 FROM cost_centers WHERE id=? AND company_id=? AND is_active=1').get(centerId,companyId))
      throw new NotFoundException('Active cost center not found in company');
    this.transaction(()=>{
      this.db.prepare('INSERT INTO cost_center_access(user_id,company_id,cost_center_id,granted_by) VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
        .run(targetUserId,companyId,centerId,actorId);
      this.audit(actorId,'cost_center.access_granted','user',targetUserId,{companyId,centerId});
    });
    return {userId:targetUserId,companyId,costCenterId:centerId,status:'granted'};
  }

  revokeAccess(actorId:string,companyId:string,centerId:string,targetUserId:string){
    this.assertCompany(actorId,companyId,'companies:manage');
    this.assertCompanyWide(actorId,companyId);
    this.transaction(()=>{
      const result=this.db.prepare('DELETE FROM cost_center_access WHERE user_id=? AND company_id=? AND cost_center_id=?')
        .run(targetUserId,companyId,centerId);
      if(!Number(result.changes))throw new NotFoundException('Cost center access grant not found');
      this.audit(actorId,'cost_center.access_revoked','user',targetUserId,{companyId,centerId});
    });
    return {userId:targetUserId,companyId,costCenterId:centerId,status:'revoked'};
  }

  scopeFor(userId:string,companyId:string,requestedCenterId?:string):string[]|null{
    const grants=this.db.prepare('SELECT cost_center_id FROM cost_center_access WHERE user_id=? AND company_id=?').all(userId,companyId) as
      {cost_center_id:string}[];
    const roots=grants.map(row=>row.cost_center_id);
    if(requestedCenterId&&!this.db.prepare('SELECT 1 FROM cost_centers WHERE id=? AND company_id=?').get(requestedCenterId,companyId))
      throw new NotFoundException('Cost center not found in company');
    let selectedRoots=roots;
    if(requestedCenterId){
      if(roots.length){
        const visible=this.descendants(companyId,roots);
        if(!visible.includes(requestedCenterId))throw new ForbiddenException('Cost center is outside the granted user scope');
      }
      selectedRoots=[requestedCenterId];
    } else if(!roots.length) return null;
    return this.descendants(companyId,selectedRoots);
  }

  assertLinesAllowed(userId:string|null,companyId:string,lines:{costCenterId?:string}[]){
    if(!userId)return;
    const scope=this.scopeFor(userId,companyId);
    if(scope===null)return;
    if(!lines.length||lines.some(line=>!line.costCenterId||!scope.includes(line.costCenterId)))
      throw new ForbiddenException('Every journal line must use a cost center within the granted user scope');
  }

  assertWarehouseAllowed(userId:string,companyId:string,warehouseId:string){
    const scope=this.scopeFor(userId,companyId);
    if(scope===null)return;
    const warehouse=this.db.prepare('SELECT cost_center_id FROM warehouses WHERE id=? AND company_id=?').get(warehouseId,companyId) as
      {cost_center_id:string|null}|undefined;
    if(!warehouse?.cost_center_id||!scope.includes(warehouse.cost_center_id))
      throw new ForbiddenException('Warehouse is outside the granted cost center scope');
  }

  warehouseIdsInScope(userId:string,companyId:string):string[]|null{
    const scope=this.scopeFor(userId,companyId);
    if(scope===null)return null;
    if(!scope.length)return [];
    const placeholders=scope.map(()=>'?').join(',');
    return (this.db.prepare(`SELECT id FROM warehouses WHERE company_id=? AND cost_center_id IN (${placeholders})`)
      .all(companyId,...scope) as {id:string}[]).map(row=>row.id);
  }

  assertCompanyWide(userId:string,companyId:string){
    if(this.db.prepare('SELECT 1 FROM cost_center_access WHERE user_id=? AND company_id=? LIMIT 1').get(userId,companyId))
      throw new ForbiddenException('This action requires unrestricted company scope');
  }

  descendants(companyId:string,roots:string[]){
    if(!roots.length)return [];
    const placeholders=roots.map(()=>'?').join(',');
    return (this.db.prepare(`WITH RECURSIVE tree(id) AS (
      SELECT id FROM cost_centers WHERE company_id=? AND id IN (${placeholders})
      UNION SELECT c.id FROM cost_centers c JOIN tree t ON c.parent_id=t.id WHERE c.company_id=?
    ) SELECT DISTINCT id FROM tree`).all(companyId,...roots,companyId) as {id:string}[]).map(row=>row.id);
  }

  assertCompany(userId:string,companyId:string,permission:string){
    if(!this.db.prepare(`SELECT 1 FROM user_company_access a JOIN companies c ON c.id=a.company_id
      JOIN users u ON u.id=a.user_id AND u.status='active' JOIN user_company_roles ur ON ur.user_id=u.id AND ur.company_id=a.company_id
      JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id
      WHERE a.user_id=? AND a.company_id=? AND c.is_active=1 AND p.code=? LIMIT 1`).get(userId,companyId,permission))
      throw new ForbiddenException(`Company access and ${permission} permission required`);
  }
  private audit(actor:string,action:string,type:string,id:string,data:Record<string,unknown>){
    this.db.prepare('INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(),actor,action,type,id,JSON.stringify(data));
  }
  private transaction<T>(run:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const value=run();this.db.exec('COMMIT');return value;}catch(error){this.db.exec('ROLLBACK');throw error;}}
}
