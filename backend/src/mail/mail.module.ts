import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { mailConfig } from './mail.config';
import { MailService } from './mail.service';
import { MailListener } from './mail.listener';

@Module({
  imports: [ConfigModule.forFeature(mailConfig)],
  providers: [MailService, MailListener],
  exports: [MailService],
})
export class MailModule {}
