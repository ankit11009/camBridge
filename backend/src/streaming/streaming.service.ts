import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as path from 'path';
import * as fs from 'fs';
import { FfmpegService } from './ffmpeg.service';
import { StreamSource } from '../plugins/camera-plugin.interface';

@Injectable()
export class StreamingService {
  private readonly logger = new Logger(StreamingService.name);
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

  getStreamDirectory(cameraId: string): string {
    return path.join(this.baseStreamsPath, cameraId);
  }

  async startStream(
    cameraId: string,
    rtspUrl: string | null,
    onError?: (error: Error) => void,
  ): Promise<StreamSource> {
    const outputDir = this.getStreamDirectory(cameraId);
    const info = this.ffmpegService.startStream(
      cameraId,
      rtspUrl,
      outputDir,
      onError,
    );
    // Never mark a device online just because the FFmpeg process spawned.
    while (this.ffmpegService.getProcessInfo(cameraId) === info) {
      if (fs.existsSync(info.playlistPath))
        return this.getStreamSource(cameraId);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new ServiceUnavailableException(
      'No live video received. Check camera availability and credentials.',
    );
  }

  stopStream(cameraId: string): boolean {
    const stopped = this.ffmpegService.stopStream(cameraId);

    // Clean up segment files on stop
    const outputDir = this.getStreamDirectory(cameraId);
    if (fs.existsSync(outputDir)) {
      try {
        const files = fs.readdirSync(outputDir);
        for (const file of files) {
          fs.unlinkSync(path.join(outputDir, file));
        }
      } catch (err) {
        this.logger.warn(
          `Could not clean up stream dir for ${cameraId}: ${(err as Error).message}`,
        );
      }
    }

    return stopped;
  }

  isStreaming(cameraId: string): boolean {
    return this.ffmpegService.isStreaming(cameraId);
  }

  getStreamSource(cameraId: string): StreamSource {
    return {
      url: `/streams/${cameraId}/stream.m3u8`,
      protocol: 'hls',
    };
  }
}
