import { ChatSmartLocal } from './engine/chat-smart-local';
import { LocalVideoProcessor } from './engine/providers/local-video';
import { ChatLocalIdentity,ChatAccessGuard,ChatIdentityController } from './engine/chat-local-identity';
import { ChatLocalFeatures } from './engine/chat-local-features';
import { LocalOtpProvider,LocalStorageProvider,LocalBackupProvider,LocalNotificationProvider } from './engine/providers/local-providers';
import { ChatBackupService } from './engine/chat-backup.service';
import { ChatRecords } from './engine/chat-records';
import { ChatEngineService } from './engine/chat-engine.service';
import { ChatMediaService } from './engine/chat-media.service';
import { ChatSocketService } from './engine/chat-socket.service';
import { ChatBusinessService } from './engine/chat-business.service';
import { ChatEngineController } from './engine/chat-engine.controller';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database.module';
import { MessagingController } from './messaging.controller';
import { MessagingService } from './messaging.service';
@Module({imports:[AuthModule,DatabaseModule],controllers:[MessagingController,ChatEngineController,ChatIdentityController],providers:[ChatSmartLocal,LocalVideoProcessor,ChatLocalIdentity,ChatAccessGuard,ChatLocalFeatures,LocalOtpProvider,LocalStorageProvider,LocalBackupProvider,LocalNotificationProvider,{provide:"IOtpProvider",useExisting:LocalOtpProvider},{provide:"IStorageProvider",useExisting:LocalStorageProvider},{provide:"IBackupProvider",useExisting:LocalBackupProvider},{provide:"INotificationProvider",useExisting:LocalNotificationProvider},MessagingService,ChatRecords,ChatEngineService,ChatMediaService,ChatSocketService,ChatBusinessService,ChatBackupService]})
export class MessagingModule {}
