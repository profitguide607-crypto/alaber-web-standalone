import { BadRequestException } from '@nestjs/common';
import { IsBoolean, IsInt, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { DatabaseSync } from 'node:sqlite';

export class PaymentDestinationProfileDto {
  @IsString() @MinLength(1) @MaxLength(120) displayName!: string;
  @IsString() @MaxLength(160) publicAccount!: string;
  @IsString() @MaxLength(160) accountHolder!: string;
  @IsString() @MaxLength(1000) instructions!: string;
  @IsString() @MaxLength(500) iconUrl!: string;
  @IsString() @MaxLength(500) appUrl!: string;
  @IsString() @MaxLength(500) storeUrl!: string;
  @IsBoolean() showProvider!: boolean;
  @IsBoolean() showAccount!: boolean;
  @IsBoolean() showInstructions!: boolean;
  @IsString() @MinLength(1) @MaxLength(80) referenceLabel!: string;
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER-1) revision!: number;
}
export function validateDestinationProfile(input: PaymentDestinationProfileDto) {
  if (!input.displayName.trim() || !input.referenceLabel.trim() || (input.showAccount && !input.publicAccount.trim())) {
    throw new BadRequestException('Payment display name, reference label and published account are required');
  }
  for (const key of ['iconUrl', 'appUrl', 'storeUrl'] as const) {
    if (!input[key]) continue;
    try {
      const url = new URL(input[key]);
      if (url.username || url.password || ['javascript:', 'data:', 'file:', 'intent:'].includes(url.protocol)
        || (key !== 'appUrl' && (url.protocol !== 'https:' || !url.hostname))) throw new Error();
    } catch { throw new BadRequestException('Invalid payment display link'); }
  }
  // Explicit whitelist: never permit edits to ledger/currency/state/id here.
  return {
    displayName: input.displayName.trim(), publicAccount: input.publicAccount.trim(),
    accountHolder: input.accountHolder.trim(), instructions: input.instructions.trim(),
    iconUrl: input.iconUrl.trim(), appUrl: input.appUrl.trim(), storeUrl: input.storeUrl.trim(),
    showProvider: input.showProvider, showAccount: input.showAccount, showInstructions: input.showInstructions,
    referenceLabel: input.referenceLabel.trim(),
  };
}
export function readDestinationProfile(db: DatabaseSync, company: string, kind: string, id: string) {
  const row = db.prepare('SELECT profile_json,revision FROM payment_destination_profiles WHERE company_id=? AND destination_kind=? AND destination_id=?')
    .get(company, kind, id) as {profile_json:string;revision:number}|undefined;
  return row ? {...JSON.parse(row.profile_json), revision:row.revision} as PaymentDestinationProfileDto : null;
}
export function publicDestinationProfile(p: PaymentDestinationProfileDto | null, legacyInstructions = '') {
  return p ? {
    destination_name: p.showProvider ? p.displayName : '', public_account: p.showAccount ? p.publicAccount : '',
    account_holder: p.showAccount ? p.accountHolder : '', public_instructions: p.showInstructions ? (p.instructions || legacyInstructions) : '',
    reference_label:p.referenceLabel, icon_url:p.iconUrl, app_url:p.appUrl, store_url:p.storeUrl,
  } : {};
}
