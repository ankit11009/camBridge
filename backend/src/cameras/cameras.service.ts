import {
  Injectable,
  NotFoundException,
  Logger,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { PluginManagerService } from '../plugins/plugin-manager.service';
import { EventsService } from '../events/events.service';
import { CameraStatusValue } from '../plugins/camera-plugin.interface';
import { CreateCameraDto } from './dto/create-camera.dto';
import { UpdateCameraDto } from './dto/update-camera.dto';
import { Camera, CameraStatus, EventType, Prisma } from '@prisma/client';

import { RecordingsService } from '../recordings/recordings.service';
import { ReconnectionService } from './reconnection.service';

export interface FormattedCamera extends Omit<Camera, 'connectionConfig'> {
  connectionConfig: Record<string, unknown>;
  recordingStartedAt: Date | null;
}

@Injectable()
export class CamerasService {
  private readonly logger = new Logger(CamerasService.name);
  private readonly connecting = new Set<string>();
  private readonly generations = new Map<string, symbol>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly pluginManager: PluginManagerService,
    private readonly eventsService: EventsService,
    private readonly recordingsService: RecordingsService,
    private readonly reconnectionService: ReconnectionService,
  ) {}

  async restoreConnections() {
    // Single-instance deployment. A persisted status alone is not live footage.
    // Recorders from the previous process cannot be resumed.
    await this.prisma.recording.updateMany({
      where: { endedAt: null },
      data: { endedAt: new Date(), failed: true },
    });
    const stale = {
      status: { in: [CameraStatus.CONNECTED, CameraStatus.CONNECTING] },
    };
    const cameras = await this.prisma.camera.findMany({
      where: stale,
      select: { id: true, ownerId: true },
    });
    await this.prisma.camera.updateMany({
      where: stale,
      data: { status: CameraStatus.DISCONNECTED },
    });
    for (const { id, ownerId } of cameras) this.scheduleRetry(ownerId, id);
  }

  private scheduleRetry(userId: string, id: string) {
    this.reconnectionService.scheduleReconnection(userId, id, async () => {
      const result = await this.connect(userId, id, true);
      if (result.status !== 'CONNECTED') throw new Error('Stream unavailable');
    });
  }

  async create(userId: string, dto: CreateCameraDto): Promise<FormattedCamera> {
    const encryptedConfig = this.encryption.encryptConfig(dto.connectionConfig);

    const camera = await this.prisma.camera.create({
      data: {
        ownerId: userId,
        name: dto.name,
        pluginType: dto.pluginType,
        connectionConfig: encryptedConfig as Prisma.InputJsonValue,
        status: CameraStatus.UNKNOWN,
      },
    });

    return this.formatCamera(camera);
  }

  async findAll(userId: string): Promise<FormattedCamera[]> {
    const cameras = await this.prisma.camera.findMany({
      where: { ownerId: userId },
      orderBy: { createdAt: 'desc' },
    });

    return cameras.map((camera) => this.formatCamera(camera));
  }

  async findOne(userId: string, id: string): Promise<FormattedCamera> {
    return this.formatCamera(await this.loadCamera(userId, id));
  }

  private async loadCamera(userId: string, id: string) {
    const camera = await this.prisma.camera.findFirst({
      where: { id, ownerId: userId },
    });

    if (!camera) {
      throw new NotFoundException(`Camera with ID ${id} not found`);
    }

    return camera;
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateCameraDto,
  ): Promise<FormattedCamera> {
    // Verify existence and ownership
    const camera = await this.loadCamera(userId, id);

    const dataToUpdate: Prisma.CameraUpdateInput = {};

    if (dto.name !== undefined) {
      dataToUpdate.name = dto.name;
    }

    if (dto.connectionConfig !== undefined) {
      const config = { ...dto.connectionConfig };
      if (camera.pluginType === 'ONVIF') {
        const old = this.encryption.decryptConfig(
          camera.connectionConfig as Record<string, unknown>,
        );
        const sameDevice =
          (config.deviceUrl ?? '') === (old.deviceUrl || old.address || '');
        if (sameDevice && config.password === undefined)
          config.password = old.password;
        if (!sameDevice && old.password && !config.password)
          throw new BadRequestException(
            'Enter the password again for the new camera address.',
          );
        if (sameDevice && old.rtspUrl && !config.deviceUrl)
          config.rtspUrl ??= old.rtspUrl;
      }
      dataToUpdate.connectionConfig = this.encryption.encryptConfig(
        config,
      ) as Prisma.InputJsonValue;
    }

    const updated = await this.prisma.camera.update({
      where: { id },
      data: dataToUpdate,
    });

    return this.formatCamera(updated);
  }

  async remove(
    userId: string,
    id: string,
  ): Promise<{ success: boolean; id: string }> {
    // Verify existence and ownership
    await this.findOne(userId, id);

    this.generations.delete(id);
    this.reconnectionService.cancelReconnection(id);

    // Stop active recording session if any
    if (this.recordingsService.isRecording(id)) {
      try {
        await this.recordingsService.stopRecording(userId, id);
      } catch (err) {
        this.logger.warn(
          `Failed to stop active recording during camera removal: ${(err as Error).message}`,
        );
      }
    }

    // Disconnect and remove plugin instance
    await this.pluginManager.removePlugin(id);

    // Delete associated events, recordings, and the camera in a transaction
    await this.prisma.$transaction([
      this.prisma.event.deleteMany({ where: { cameraId: id } }),
      this.prisma.recording.deleteMany({ where: { cameraId: id } }),
      this.prisma.camera.delete({ where: { id } }),
    ]);

    await this.recordingsService.removeCameraFiles(id);
    return { success: true, id };
  }

  /**
   * Triggers connection via the appropriate plugin and coordinates real-time status updates
   */
  async connect(
    userId: string,
    id: string,
    automatic = false,
  ): Promise<{
    id: string;
    status: CameraStatusValue;
    lastSeenAt: Date;
    streamSource?: any;
  }> {
    const camera = await this.loadCamera(userId, id);
    if (this.connecting.has(id))
      throw new ConflictException('Connection already pending');
    if (automatic && !this.reconnectionService.isReconnecting(id))
      throw new ConflictException('Retry cancelled');
    if (!automatic) this.reconnectionService.cancelReconnection(id);
    const config = this.encryption.decryptConfig(
      camera.connectionConfig as Record<string, unknown>,
    );
    this.connecting.add(id);
    const generation = Symbol();
    this.generations.set(id, generation);
    try {
      const now = new Date();
      let established = false;

      // Plugins can report several states without awaiting persistence. Serialize
      // writes and broadcasts so CONNECTING cannot arrive after ERROR.
      let statusQueue = Promise.resolve();
      let latestStatus: CameraStatusValue | undefined;
      let updatedTime = now;
      const onStatusChange = (newStatus: CameraStatusValue) => {
        if (
          this.generations.get(id) !== generation ||
          newStatus === latestStatus
        )
          return statusQueue;
        latestStatus = newStatus;
        const timestamp = new Date(
          Math.max(Date.now(), updatedTime.getTime() + 1),
        );
        updatedTime = timestamp;
        statusQueue = statusQueue.then(async () => {
          if (this.generations.get(id) !== generation) return;
          try {
            await this.prisma.camera.update({
              where: { id },
              data: {
                status: newStatus as CameraStatus,
                lastSeenAt: timestamp,
              },
            });
          } catch (err) {
            this.logger.warn(
              `Failed to persist camera status: ${(err as Error).message}`,
            );
          }
          if (this.generations.get(id) !== generation) return;
          if (
            established &&
            newStatus === 'ERROR' &&
            camera.pluginType !== 'MOCK'
          ) {
            if (this.recordingsService.isRecording(id)) {
              await this.recordingsService
                .stopRecordingInternal(id, true)
                .catch(() => undefined);
            }
            if (this.generations.get(id) === generation)
              this.scheduleRetry(userId, id);
          }
          this.eventsService.emitCameraStatus(id, newStatus, timestamp);
        });
        return statusQueue;
      };
      await onStatusChange('CONNECTING');
      if (this.generations.get(id) !== generation)
        throw new ConflictException('Connection cancelled');
      try {
        const result = await this.pluginManager.connect(
          id,
          camera.pluginType,
          config,
          onStatusChange,
        );
        // Use the latest callback state if the stream failed during connect.
        await onStatusChange(
          latestStatus === 'CONNECTING' ? result : latestStatus!,
        );
        await statusQueue;
      } catch (err) {
        await onStatusChange('ERROR');
        throw err;
      }
      const finalStatus = latestStatus!;
      established = finalStatus === 'CONNECTED';

      const streamSource = await this.pluginManager.getStreamSource(id);

      return {
        id,
        status: finalStatus,
        lastSeenAt: updatedTime,
        streamSource,
      };
    } finally {
      this.connecting.delete(id);
    }
  }

  /**
   * Triggers disconnection via plugin and broadcasts status
   */
  async disconnect(
    userId: string,
    id: string,
  ): Promise<{ id: string; status: CameraStatusValue }> {
    await this.findOne(userId, id);

    this.generations.delete(id);
    if (this.recordingsService.isRecording(id)) {
      await this.recordingsService
        .stopRecording(userId, id)
        .catch(() => undefined);
    }
    this.reconnectionService.cancelReconnection(id);
    const finalStatus = await this.pluginManager.disconnect(id);
    this.reconnectionService.cancelReconnection(id);
    const now = new Date();

    await this.prisma.camera.update({
      where: { id },
      data: {
        status: finalStatus as CameraStatus,
        lastSeenAt: now,
      },
    });

    this.eventsService.emitCameraStatus(id, finalStatus, now);

    return {
      id,
      status: finalStatus,
    };
  }

  /**
   * Retrieves live status of a camera from its plugin
   */
  async getStatus(
    userId: string,
    id: string,
  ): Promise<{ id: string; status: CameraStatusValue }> {
    const camera = await this.findOne(userId, id);
    const status = await this.pluginManager.getStatus(
      id,
      camera.status as CameraStatusValue,
    );

    return {
      id,
      status,
    };
  }

  /**
   * Retrieves the current stream source (e.g. HLS playlist URL) for a camera
   */
  async getStreamSource(userId: string, id: string) {
    await this.findOne(userId, id);
    const streamSource = await this.pluginManager.getStreamSource(id);
    return {
      id,
      streamSource,
    };
  }

  /**
   * Discovers ONVIF cameras on the local network
   */
  async discoverCameras() {
    return this.pluginManager.discover();
  }

  /**
   * Queries stored events for a camera
   */
  async getCameraEvents(
    userId: string,
    cameraId: string,
    limit?: number,
    type?: EventType,
    search?: string,
    startDate?: string,
    endDate?: string,
  ) {
    await this.findOne(userId, cameraId);
    return this.eventsService.getEvents(
      cameraId,
      limit,
      type,
      search,
      startDate,
      endDate,
    );
  }

  /**
   * Triggers a simulated event (e.g. MOTION) for a camera and persists/broadcasts it
   */
  async triggerCameraEvent(
    userId: string,
    cameraId: string,
    type: EventType = 'MOTION',
    payload?: Record<string, any>,
  ) {
    await this.findOne(userId, cameraId);
    const eventPayload = payload ?? {
      message: 'Motion detected in active zone',
      confidence: 0.95,
      source: 'motion_detector',
      timestamp: new Date().toISOString(),
    };

    if (type === 'MOTION') {
      this.recordingsService.handleMotionEvent(cameraId).catch((err) => {
        this.logger.warn(
          `Event-triggered recording failed for camera ${cameraId}: ${(err as Error).message}`,
        );
      });
    }

    return this.eventsService.recordAndEmitEvent(cameraId, type, eventPayload);
  }

  private formatCamera(camera: Camera): FormattedCamera {
    const connectionConfig: Record<string, unknown> = {};
    if (camera.pluginType !== 'RTSP') {
      const stored = this.encryption.decryptConfig(
        camera.connectionConfig as Record<string, unknown>,
      );
      if (camera.pluginType === 'MOCK') {
        for (const key of [
          'simulateIntervalMs',
          'connectDelayMs',
          'simulateError',
        ])
          if (stored[key] !== undefined) connectionConfig[key] = stored[key];
      } else {
        connectionConfig.hasPassword = !!stored.password;
        connectionConfig.hasRtspUrl = !!stored.rtspUrl;
        connectionConfig.username = stored.username;
        try {
          const url = new URL(String(stored.deviceUrl || stored.address));
          if (['http:', 'https:'].includes(url.protocol))
            connectionConfig.deviceUrl = url.origin + url.pathname;
        } catch {
          /* A direct RTSP stream may have no ONVIF URL. */
        }
      }
    }
    const recordingStartedAt =
      this.recordingsService.getActiveSession(camera.id)?.startedAt ?? null;
    return { ...camera, connectionConfig, recordingStartedAt };
  }
}
