import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { CatalogQueryDto, CatalogScopeDto } from './catalog.dto';
import { CatalogService } from './catalog.service';
import { CatalogAdminService } from './catalog-admin.service';
import { CreateCategoryDto, CreateProductDto, SetPriceDto, UpdateProductDto, VariantCompositionDto } from './catalog-admin.dto';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { CatalogImageService } from './catalog-image.service';
import { CreateCatalogImageDto, UpdateCatalogImageDto } from './catalog-image.dto';
import { CatalogUploadService } from './catalog-upload.service';
import { CreateCatalogUploadDto } from './catalog-upload.dto';

@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalog: CatalogService,private readonly admin:CatalogAdminService,private readonly images:CatalogImageService,private readonly uploads:CatalogUploadService) {}
  @Get('categories') categories() { return this.catalog.categories(); }
  @Get('brands') brands() { return this.catalog.brands(); }
  @Get('companies') companies() { return this.catalog.companies(); }
  @Get('companies/:companyId/warehouses') warehouses(@Param('companyId') companyId:string) { return this.catalog.storefrontWarehouses(companyId); }
  @Get('products') products(@Query() query: CatalogQueryDto) { return this.catalog.products(query); }
  @Get('products/:idOrSlug') product(@Param('idOrSlug') idOrSlug: string,@Query() scope:CatalogScopeDto) {
    return this.catalog.product(idOrSlug,scope);
  }
  @Post('companies/:companyId/categories') @UseGuards(AccessTokenGuard)
  createCategory(@Req() req:{userId:string},@Param('companyId') companyId:string,@Body() body:CreateCategoryDto){
    return this.admin.createCategory(req.userId,companyId,body);
  }
  @Get('companies/:companyId/drafts') @UseGuards(AccessTokenGuard)
  drafts(@Req() req:{userId:string},@Param('companyId') companyId:string){
    return this.admin.listDrafts(req.userId,companyId);
  }
  @Get('companies/:companyId/products') @UseGuards(AccessTokenGuard)
  adminProducts(@Req() req:{userId:string},@Param('companyId') companyId:string,@Query('q') query=''){
    return this.admin.listProducts(req.userId,companyId,query);
  }
  @Get('companies/:companyId/recipes') @UseGuards(AccessTokenGuard)
  recipes(@Req() req:{userId:string},@Param('companyId') companyId:string,@Query('productId') productId?:string){
    return this.admin.listRecipes(req.userId,companyId,productId);
  }
  @Get('companies/:companyId/products/:productId/images') @UseGuards(AccessTokenGuard)
  imagesList(@Req() req:{userId:string},@Param('companyId') companyId:string,@Param('productId') productId:string){
    return this.images.list(req.userId,companyId,productId);
  }
  @Post('companies/:companyId/products/:productId/images') @UseGuards(AccessTokenGuard)
  imageCreate(@Req() req:{userId:string},@Param('companyId') companyId:string,@Param('productId') productId:string,@Body() body:CreateCatalogImageDto){
    return this.images.create(req.userId,companyId,productId,body);
  }
  @Post('companies/:companyId/products/:productId/images/upload-session') @UseGuards(AccessTokenGuard)
  uploadSession(@Req() req:{userId:string},@Param('companyId') companyId:string,@Param('productId') productId:string,@Body() body:CreateCatalogUploadDto){
    return this.uploads.create(req.userId,companyId,productId,body);
  }
  @Patch('companies/:companyId/products/:productId/images/:imageId') @UseGuards(AccessTokenGuard)
  imageUpdate(@Req() req:{userId:string},@Param('companyId') companyId:string,@Param('productId') productId:string,@Param('imageId') imageId:string,@Body() body:UpdateCatalogImageDto){
    return this.images.update(req.userId,companyId,productId,imageId,body);
  }
  @Delete('companies/:companyId/products/:productId/images/:imageId') @UseGuards(AccessTokenGuard)
  imageRemove(@Req() req:{userId:string},@Param('companyId') companyId:string,@Param('productId') productId:string,@Param('imageId') imageId:string){
    return this.images.remove(req.userId,companyId,productId,imageId);
  }
  @Post('companies/:companyId/products') @UseGuards(AccessTokenGuard)
  createProduct(@Req() req:{userId:string},@Param('companyId') companyId:string,@Body() body:CreateProductDto){
    return this.admin.createProduct(req.userId,companyId,body);
  }
  @Patch('companies/:companyId/products/:productId') @UseGuards(AccessTokenGuard)
  updateProduct(@Req() req:{userId:string},@Param('companyId') companyId:string,@Param('productId') productId:string,@Body() body:UpdateProductDto){
    return this.admin.updateProduct(req.userId,companyId,productId,body);
  }
  @Post('companies/:companyId/variants/:variantId/prices') @UseGuards(AccessTokenGuard)
  setPrice(@Req() req:{userId:string},@Param('companyId') companyId:string,@Param('variantId') variantId:string,@Body() body:SetPriceDto){
    return this.admin.setPrice(req.userId,companyId,variantId,body.amountMinor);
  }
  @Patch('companies/:companyId/products/:productId/publish') @UseGuards(AccessTokenGuard)
  publishProduct(@Req() req:{userId:string},@Param('companyId') companyId:string,@Param('productId') productId:string){
    return this.admin.publishProduct(req.userId,companyId,productId);
  }
  @Put('companies/:companyId/variants/:variantId/composition') @UseGuards(AccessTokenGuard)
  setComposition(@Req() req:{userId:string},@Param('companyId') companyId:string,@Param('variantId') variantId:string,
    @Body() body:VariantCompositionDto){
    return this.admin.setComposition(req.userId,companyId,variantId,body.itemKind,body.components??[]);
  }
}
