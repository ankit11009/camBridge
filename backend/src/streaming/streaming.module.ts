import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PlaybackAccess } from './playback-access';
import { FfmpegService } from './ffmpeg.service';
import { StreamingService } from './streaming.service';
import { StreamingController } from './streaming.controller';

@Module({
  imports: [JwtModule.register({})],
  controllers: [StreamingController],
  providers: [FfmpegService, StreamingService, PlaybackAccess],
  exports: [FfmpegService, StreamingService, PlaybackAccess],
})
export class StreamingModule {}
