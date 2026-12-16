import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database.module';
import { AlaberConnectController } from './alaber-connect.controller';
import { AlaberConnectCryptoService } from './alaber-connect-crypto.service';
import { AlaberConnectService } from './alaber-connect.service';

@Module({ imports:[DatabaseModule,AuthModule], controllers:[AlaberConnectController], providers:[AlaberConnectService,AlaberConnectCryptoService], exports:[AlaberConnectService] })
export class AlaberConnectModule {}
