import { Body, Controller, Get, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { CreatePaymentMethodDto, CustomerPaymentProofQueryDto, PaymentMethodStatusDto, PaymentProofQueryDto, RetentionDto, ReviewPaymentProofDto, SubmitPaymentProofDto } from './payments.dto';
import { PaymentsService } from './payments.service';

type UserRequest = { userId: string };
@Controller('companies')
@UseGuards(AccessTokenGuard)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get(':companyId/payment-methods/admin')
  adminMethods(@Req() req: UserRequest, @Param('companyId') companyId: string) {
    return this.payments.adminMethods(req.userId, companyId);
  }

  @Get(':companyId/payment-methods')
  methods(@Req() req: UserRequest, @Param('companyId') companyId: string) {
    return this.payments.publicMethods(req.userId, companyId);
  }
  @Post(':companyId/payment-proofs')
  submit(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: SubmitPaymentProofDto) {
    return this.payments.submitProof(req.userId, companyId, body.invoiceId, body.methodId, body.reference);
  }
  @Get(':companyId/payment-proofs/mine')
  customerProofs(@Req() req: UserRequest, @Param('companyId') companyId: string, @Query() query: CustomerPaymentProofQueryDto) {
    return this.payments.customerProofs(req.userId, companyId, query.invoiceId);
  }
  @Get(':companyId/payment-proofs')
  proofs(@Req() req: UserRequest, @Param('companyId') companyId: string, @Query() query: PaymentProofQueryDto) {
    return this.payments.listProofs(req.userId, companyId, query.status);
  }
  @Get(':companyId/payment-proofs/:proofId/readback')
  @Header('Cache-Control', 'no-store')
  proofReadback(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('proofId') proofId: string) {
    return this.payments.proofReadback(req.userId, companyId, proofId);
  }
  @Post(':companyId/payment-proofs/:proofId/review')
  review(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('proofId') proofId: string,
    @Body() body: ReviewPaymentProofDto) {
    return this.payments.review(req.userId, companyId, proofId, body);
  }
  @Patch(':companyId/payment-settings/retention')
  retention(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: RetentionDto) {
    return this.payments.retention(req.userId, companyId, body.retentionDays);
  }
  @Post(':companyId/payment-methods')
  createMethod(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: CreatePaymentMethodDto) {
    return this.payments.createMethod(req.userId, companyId, body);
  }
  @Patch(':companyId/payment-methods/:methodId/status')
  methodStatus(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('methodId') methodId: string,
    @Body() body: PaymentMethodStatusDto) {
    return this.payments.setMethodStatus(req.userId, companyId, methodId, body.isActive);
  }
}
