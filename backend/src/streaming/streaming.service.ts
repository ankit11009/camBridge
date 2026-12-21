import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as path from 'path';
import * as fs from 'fs';
import { FfmpegService } from './ffmpeg.service';
import { StreamSource } from '../plugins/camera-plugin.interface';

@Injectable()
export class StreamingService {
  private readonly baseStreamsPath: string;

  constructor(
    private readonly ffmpegService: FfmpegService,
    private readonly configService: ConfigService,
  ) {
    this.baseStreamsPath = this.configService.get<string>(
      'STREAMS_PATH',
      path.join(process.cwd(), 'streams'),
    );
    // Ensure base streams directory exists
    if (!fs.existsSync(this.baseStreamsPath)) {
      fs.mkdirSync(this.baseStreamsPath, { recursive: true });
    }
  }

  getStreamDirectory(cameraId: string): string | undefined {
    return this.ffmpegService.getProcessInfo(cameraId)?.outputDir;
  }

  startStream(
    cameraId: string,
    rtspUrl: string,
    onError?: (error: Error) => void,
    onReady?: () => void,
  ): StreamSource {
    const outputDir = path.join(this.baseStreamsPath, cameraId);
    this.ffmpegService.startStream(
      cameraId,
      rtspUrl,
      outputDir,
      onError,
      onReady,
    );

    return this.getStreamSource(cameraId);
  }

  stopStream(cameraId: string): boolean {
    return this.ffmpegService.stopStream(cameraId);
  }

  getStreamSource(cameraId: string): StreamSource {
    return {
      url: `/streams/${cameraId}/stream.m3u8`,
      protocol: 'hls',
    };
  }
}
