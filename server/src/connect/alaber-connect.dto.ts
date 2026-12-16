import { IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUrl, MaxLength, MinLength } from 'class-validator';

const LOCALES = ['ye', 'sa', 'eg', 'en'] as const;

export class MerchantDto {
  @IsString() @MinLength(1) @MaxLength(100) merchantId!: string;
}

export class SaveWhatsappDto extends MerchantDto {
  @IsOptional() @IsString() @MaxLength(80) whatsappNumber?: string;
  @IsOptional() @IsString() @MaxLength(200) phoneNumberId?: string;
  @IsOptional() @IsString() @MaxLength(200) wabaId?: string;
  // An empty token is an intentional "keep the current token" update.
  @IsOptional() @IsString() @MaxLength(8192) accessToken?: string;
  @IsOptional() @IsString() @MaxLength(120) assistantName?: string;
  @IsOptional() @IsIn(LOCALES) assistantLocale?: (typeof LOCALES)[number];
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class SaveStoreDto extends MerchantDto {
  @IsString() @MinLength(8) @MaxLength(2048) storeApiUrl!: string;
  @IsOptional() @IsString() @MaxLength(8192) storeApiKey?: string;
}

export class SaveKnowledgeDto extends MerchantDto {
  @IsOptional() @IsString() @MaxLength(5000) welcomeMessage?: string;
  @IsOptional() @IsString() @MaxLength(5000) nonRegisteredMessage?: string;
  @IsOptional() @IsString() @MaxLength(10000) returnPolicy?: string;
  @IsOptional() @IsString() @MaxLength(5000) paymentMethods?: string;
  @IsOptional() @IsString() @MaxLength(5000) shippingZones?: string;
  @IsOptional() @IsArray() faqs?: unknown[];
  @IsOptional() @IsObject() features?: Record<string, unknown>;
  @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(2048) storefrontUrl?: string;
  @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(2048) appDownloadUrl?: string;
  @IsOptional() @IsString() @MaxLength(12000) customPrompt?: string;
}

export class TestWhatsappDto extends MerchantDto {
  @IsString() @MinLength(5) @MaxLength(40) toPhone!: string;
}

export class AssistantChatDto extends MerchantDto {
  @IsString() @MinLength(1) @MaxLength(4000) message!: string;
  @IsOptional() @IsString() @MaxLength(120) screenName?: string;
  @IsOptional() @IsString() @MaxLength(120) screenContext?: string;
  @IsOptional() @IsString() @MaxLength(120) productId?: string;
  // Kept for the existing client contract; the service deliberately ignores it.
  @IsOptional() @IsString() @MaxLength(120) customerId?: string;
}
