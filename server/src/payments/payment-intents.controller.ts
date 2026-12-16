import { createHmac, timingSafeEqual } from 'node:crypto';
import { Body, Controller, Headers, Param, Post, Req, UseGuards, UnauthorizedException, ServiceUnavailableException } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { CreatePaymentAttemptDto, CreatePaymentIntentDto, PaymentIntentWebhookDto } from './payments.dto';
import { PaymentIntentsService } from './payment-intents.service';

type UserRequest = { userId: string };
@Controller()
export class PaymentIntentsController {
  constructor(private readonly intents: PaymentIntentsService) {}

  @UseGuards(AccessTokenGuard)
  @Post('companies/:companyId/payment-intents')
  create(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: CreatePaymentIntentDto) {
    return this.intents.create(req.userId, companyId, body.invoiceId, body.methodId);
  }

  @UseGuards(AccessTokenGuard)
  @Post('companies/:companyId/payment-intents/:intentId/attempts')
  attempt(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('intentId') intentId: string, @Body() body: CreatePaymentAttemptDto) {
    return this.intents.createAttempt(req.userId, companyId, intentId, body.packageName);
  }

  @UseGuards(AccessTokenGuard)
  @Post('companies/:companyId/payment-intents/:intentId/returned')
  returned(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('intentId') intentId: string) {
    return this.intents.markReturned(req.userId, companyId, intentId);
  }

  @Post('payment-webhooks/:provider')
  webhook(@Param('provider') provider: string, @Headers('x-payment-signature') signature: string | undefined, @Body() body: PaymentIntentWebhookDto) {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    const configured=process.env.PAYMENT_WEBHOOK_PROVIDER;
    if(!secret||!configured)throw new ServiceUnavailableException('Payment webhook provider configuration is incomplete');
    if(provider!==configured||!signature||!/^([a-f0-9]{64})$/i.test(signature)||[body.eventId,body.intentId,body.status,body.currency??'',body.externalReference??''].some(v=>v.includes('|')))throw new UnauthorizedException('Invalid configured webhook evidence');
    const canonical = `${body.eventId}|${body.intentId}|${body.status}|${body.amountMinor ?? ''}|${body.currency ?? ''}|${body.externalReference ?? ''}`;
    const expected = createHmac('sha256', secret).update(canonical).digest('hex');
    const valid = signature.length === expected.length && timingSafeEqual(Buffer.from(signature.toLowerCase(),'hex'), Buffer.from(expected,'hex'));
    if (!valid) throw new UnauthorizedException('Invalid payment webhook signature');
    return this.intents.webhook(provider, body);
  }
}
