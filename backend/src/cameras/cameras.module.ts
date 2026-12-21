import { Module } from '@nestjs/common';
import { StreamingModule } from '../streaming/streaming.module';
import { CamerasService } from './cameras.service';
import { CamerasController } from './cameras.controller';
import { PluginManagerModule } from '../plugins/plugin-manager.module';
import { EventsModule } from '../events/events.module';
import { RecordingsModule } from '../recordings/recordings.module';
import { ReconnectionService } from './reconnection.service';

@Module({
  imports: [
    StreamingModule,
    PluginManagerModule,
    EventsModule,
    RecordingsModule,
  ],
  controllers: [CamerasController],
  providers: [CamerasService, ReconnectionService],
  exports: [CamerasService, ReconnectionService],
})
export class CamerasModule {}
