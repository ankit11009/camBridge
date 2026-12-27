import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ServiceUnavailableException,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { RecordingTrigger } from '@prisma/client';
import { promisify } from 'util';
import { spawn, ChildProcess, execFile } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

export interface FormattedRecording {
  id: string;
  cameraId: string;
  filePath: string;
  failed: boolean;
  videoUrl: string;
  duration: number | null;
  sizeBytes: number | null;
  trigger: RecordingTrigger;
  startedAt: Date;
  finishedAt: Date | null;
}

export interface ActiveRecordingSession {
  recordingId: string;
  cameraId: string;
  filePath: string;
  process?: ChildProcess;
  closed?: Promise<void>;
  stopping?: Promise<FormattedRecording>;
  trigger: RecordingTrigger;
  startedAt: Date;
  autoStopTimer?: NodeJS.Timeout;
}

@Injectable()
export class RecordingsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RecordingsService.name);
  private readonly baseRecordingsPath: string;
  private readonly activeRecordings = new Map<string, ActiveRecordingSession>();
  private readonly starting = new Set<string>();
  private cleanupInterval?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {
    const envPath = this.configService.get<string>('RECORDINGS_PATH');
    this.baseRecordingsPath = path.resolve(envPath || 'recordings');
    fs.mkdirSync(this.baseRecordingsPath, { recursive: true });
    fs.accessSync(this.baseRecordingsPath, fs.constants.W_OK);
  }

  async onModuleInit() {
    // An unclosed clip from a previous process must never appear as live.
    await this.prisma.recording?.updateMany?.({
      where: { endedAt: null },
      data: { endedAt: new Date(), failed: true },
    });

    // Run initial cleanup of expired recordings and schedule daily cleanup
    await this.cleanUpOldRecordings().catch((err) => {
      this.logger.warn(
        `Initial retention cleanup failed: ${(err as Error).message}`,
      );
    });
    this.cleanupInterval = setInterval(
      () => {
        this.cleanUpOldRecordings().catch((err) => {
          this.logger.warn(
            `Scheduled retention cleanup failed: ${(err as Error).message}`,
          );
        });
      },
      24 * 60 * 60 * 1000,
    );
    this.cleanupInterval.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.cleanupInterval);
    await Promise.allSettled(
      Array.from(this.activeRecordings.keys(), (id) =>
        this.stopRecordingInternal(id),
      ),
    );
  }

  getRecordingDirectory(cameraId: string): string {
    const dir = path.join(this.baseRecordingsPath, cameraId);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  async removeCameraFiles(cameraId: string) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(cameraId))
      throw new BadRequestException();
    await fs.promises.rm(path.join(this.baseRecordingsPath, cameraId), {
      recursive: true,
      force: true,
    });
  }

  isRecording(cameraId: string): boolean {
    return this.activeRecordings.has(cameraId);
  }

  getActiveSession(cameraId: string): ActiveRecordingSession | undefined {
    return this.activeRecordings.get(cameraId);
  }

  /**
   * Starts a recording session for a camera
   */
  async startRecording(
    userId: string,
    cameraId: string,
    trigger: RecordingTrigger = RecordingTrigger.MANUAL,
    durationSec?: number,
  ): Promise<FormattedRecording> {
    const camera = await this.prisma.camera.findFirst({
      where: { id: cameraId, ownerId: userId },
    });

    if (!camera) {
      throw new NotFoundException(`Camera not found: ${cameraId}`);
    }

    if (this.starting.has(cameraId) || this.activeRecordings.has(cameraId)) {
      throw new BadRequestException(
        `Camera ${cameraId} is already actively recording.`,
      );
    }

    const playlist = path.join(
      this.configService.get<string>('STREAMS_PATH') || 'streams',
      cameraId,
      'stream.m3u8',
    );
    const live = camera.status === 'CONNECTED' && fs.existsSync(playlist);
    if (!live && camera.pluginType !== 'MOCK') {
      throw new BadRequestException(
        'Connect the camera and wait for video before recording.',
      );
    }
    this.starting.add(cameraId);
    try {
      const outputDir = this.getRecordingDirectory(cameraId);
      const timestamp = Date.now();
      const filename = `rec_${timestamp}.mp4`;
      const outputPath = path.join(outputDir, filename);
      const startedAt = new Date();

      const createdRecord = await this.prisma.recording.create({
        data: {
          cameraId,
          filePath: outputPath,
          triggeredBy: trigger,
          startedAt,
        },
      });

      const session: ActiveRecordingSession = {
        recordingId: createdRecord.id,
        cameraId,
        filePath: outputPath,
        trigger,
        startedAt,
      };

      if (live) {
        const proc = spawn(
          'ffmpeg',
          [
            '-nostdin',
            '-loglevel',
            'error',
            '-live_start_index',
            '-1',
            '-i',
            playlist,
            '-c:v',
            'copy',
            '-an',
            '-movflags',
            '+faststart',
            outputPath,
          ],
          { stdio: 'ignore' },
        );
        session.process = proc;
        session.closed = new Promise<void>((resolve) => {
          proc.once('error', () =>
            this.logger.warn('Recorder failed to start for camera ' + cameraId),
          );
          proc.once('close', () => {
            resolve();
            if (
              !session.stopping &&
              this.activeRecordings.get(cameraId) === session
            ) {
              this.stopRecordingInternal(cameraId, true).catch(() =>
                this.logger.warn(
                  'Recording interrupted for camera ' + cameraId,
                ),
              );
            }
          });
        });
      } else {
        // An offline simulated device is the only permitted fixture source.
        try {
          fs.copyFileSync(
            path.resolve('assets', 'sample-recording.mp4'),
            outputPath,
            fs.constants.COPYFILE_EXCL,
          );
        } catch {
          await this.prisma.recording.update({
            where: { id: createdRecord.id },
            data: { failed: true, endedAt: new Date() },
          });
          throw new ServiceUnavailableException(
            'Mock fixture could not be saved',
          );
        }
      }

      // Auto-stop timer if durationSec is specified (e.g. event-triggered recording)
      if (durationSec && durationSec > 0) {
        session.autoStopTimer = setTimeout(() => {
          this.stopRecordingInternal(cameraId).catch((err) => {
            this.logger.warn(
              `Auto-stop recording failed for ${cameraId}: ${(err as Error).message}`,
            );
          });
        }, durationSec * 1000);
        session.autoStopTimer.unref();
      }

      this.activeRecordings.set(cameraId, session);
      this.logger.log(
        `Started recording for camera ${cameraId} (ID: ${createdRecord.id}, trigger: ${trigger})`,
      );

      return this.formatRecording(createdRecord);
    } finally {
      this.starting.delete(cameraId);
    }
  }

  /**
   * Stops an ongoing recording session
   */
  async stopRecording(
    userId: string,
    cameraId: string,
  ): Promise<FormattedRecording> {
    const camera = await this.prisma.camera.findFirst({
      where: { id: cameraId, ownerId: userId },
    });

    if (!camera) {
      throw new NotFoundException(`Camera not found: ${cameraId}`);
    }

    return this.stopRecordingInternal(cameraId);
  }

  /**
   * Internal stop logic
   */
  async stopRecordingInternal(
    cameraId: string,
    interrupted = false,
  ): Promise<FormattedRecording> {
    const session = this.activeRecordings.get(cameraId);
    if (!session) throw new BadRequestException('No active recording');
    session.stopping ??= this.finalize(session, interrupted).finally(() =>
      this.activeRecordings.delete(cameraId),
    );
    return session.stopping;
  }

  private async finalize(
    session: ActiveRecordingSession,
    interrupted: boolean,
  ) {
    clearTimeout(session.autoStopTimer);
    if (
      session.process &&
      session.closed &&
      session.process.exitCode === null &&
      session.process.signalCode === null
    ) {
      const proc = session.process;
      proc.kill('SIGINT');
      const kill = setTimeout(() => proc.kill('SIGKILL'), 8000);
      try {
        await session.closed;
      } finally {
        clearTimeout(kill);
      }
    }
    // Wait for the MP4 index and validate the video track before offering playback.
    let failed = interrupted;
    try {
      const { stdout } = await promisify(execFile)(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=duration',
          '-of',
          'default=nw=1:nk=1',
          session.filePath,
        ],
        { timeout: 5000 },
      );
      if (!(Number(stdout) > 0)) failed = true;
    } catch {
      failed = true;
    }
    const updated = await this.prisma.recording.update({
      where: { id: session.recordingId },
      data: { endedAt: new Date(), failed },
    });
    if (failed)
      throw new ServiceUnavailableException(
        'Recording was interrupted or no playable video was captured.',
      );
    return this.formatRecording(updated);
  }

  /**
   * Lists all recordings for a camera
   */
  async listRecordings(
    userId: string,
    cameraId: string,
  ): Promise<FormattedRecording[]> {
    const camera = await this.prisma.camera.findFirst({
      where: { id: cameraId, ownerId: userId },
    });

    if (!camera) {
      throw new NotFoundException(`Camera not found: ${cameraId}`);
    }

    const records = await this.prisma.recording.findMany({
      where: { cameraId },
      orderBy: { startedAt: 'desc' },
    });

    return records.map((r) => this.formatRecording(r));
  }

  /**
   * Trigger automated event capture on MOTION event
   */
  async handleMotionEvent(cameraId: string, durationSec = 15): Promise<void> {
    // If already recording, do not spawn another concurrent recording
    if (this.isRecording(cameraId)) {
      return;
    }

    const camera = await this.prisma.camera.findUnique({
      where: { id: cameraId },
    });

    if (!camera) return;

    this.logger.log(
      `Initiating event-triggered recording for camera ${cameraId} (${durationSec}s)`,
    );

    try {
      await this.startRecording(
        camera.ownerId,
        cameraId,
        RecordingTrigger.EVENT,
        durationSec,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to start event-triggered recording: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Resolves safe local path for playback streaming
   */
  async getRecordingFilePath(
    cameraId: string,
    filename: string,
  ): Promise<string | null> {
    if (!/^rec_\d+\.mp4$/.test(filename)) return null;
    const filePath = path.resolve(this.baseRecordingsPath, cameraId, filename);
    const record = await this.prisma.recording.findFirst({
      where: { cameraId, filePath, endedAt: { not: null }, failed: false },
      select: { id: true },
    });
    if (
      !record ||
      !fs.existsSync(filePath) ||
      fs.realpathSync(filePath) !== filePath
    )
      return null;
    return filePath;
  }

  /**
   * Cleans up recordings older than retentionDays (storage management)
   */
  async cleanUpOldRecordings(retentionDays = 7): Promise<number> {
    const cutoffDate = new Date(
      Date.now() - retentionDays * 24 * 60 * 60 * 1000,
    );
    const expiredRecordings = await this.prisma.recording.findMany({
      where: {
        endedAt: { not: null },
        startedAt: { lt: cutoffDate },
      },
    });

    const removed: string[] = [];
    for (const rec of expiredRecordings) {
      try {
        if (fs.existsSync(rec.filePath)) {
          fs.unlinkSync(rec.filePath);
        }
      } catch (err) {
        this.logger.warn(
          `Failed to delete recording file ${rec.filePath}: ${(err as Error).message}`,
        );
        continue;
      }
      removed.push(rec.id);
    }

    const deletedCount = removed.length;
    if (deletedCount > 0) {
      await this.prisma.recording.deleteMany({
        where: {
          id: { in: removed },
        },
      });
      this.logger.log(
        `Retention policy: purged ${deletedCount} recording(s) older than ${retentionDays} days`,
      );
    }

    return deletedCount;
  }

  private formatRecording(record: any): FormattedRecording {
    const filename = path.basename(record.filePath);
    let sizeBytes: number | null =
      record.sizeBytes !== undefined && record.sizeBytes !== null
        ? Number(record.sizeBytes)
        : null;
    if (sizeBytes === null && fs.existsSync(record.filePath)) {
      try {
        sizeBytes = fs.statSync(record.filePath).size;
      } catch {
        sizeBytes = null;
      }
    }

    const duration =
      record.endedAt && record.startedAt
        ? Math.max(
            1,
            Math.round(
              (new Date(record.endedAt).getTime() -
                new Date(record.startedAt).getTime()) /
                1000,
            ),
          )
        : null;

    return {
      id: record.id,
      cameraId: record.cameraId,
      filePath: filename,
      failed: record.failed ?? false,
      videoUrl: `/recordings/${record.cameraId}/${filename}`,
      duration,
      sizeBytes,
      trigger: record.triggeredBy,
      startedAt: record.startedAt,
      finishedAt: record.endedAt ?? null,
    };
  }
}
