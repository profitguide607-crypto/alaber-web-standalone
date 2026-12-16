import { Controller, Get, Param, Patch, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { NotificationsService } from './notifications.service';

@Controller('companies/:companyId/notifications')
@UseGuards(AccessTokenGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@Req() req: { userId: string }, @Param('companyId') companyId: string, @Query('status') status?: string) {
    return this.notifications.list(req.userId, companyId, status);
  }

  @Get('unread-count')
  unreadCount(@Req() req: { userId: string }, @Param('companyId') companyId: string) {
    return this.notifications.unreadCount(req.userId, companyId);
  }

  @Patch(':notificationId/read')
  read(@Req() req: { userId: string }, @Param('companyId') companyId: string, @Param('notificationId') notificationId: string) {
    return this.notifications.markRead(req.userId, companyId, notificationId);
  }

  @Patch(':notificationId/resolve')
  resolve(@Req() req: { userId: string }, @Param('companyId') companyId: string, @Param('notificationId') notificationId: string) {
    return this.notifications.resolve(req.userId, companyId, notificationId);
  }
}
