import { Injectable, NotFoundException, Logger } from '@nestjs/common';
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
}

@Injectable()
export class CamerasService {
  private readonly logger = new Logger(CamerasService.name);
  private readonly manualDisconnects = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly pluginManager: PluginManagerService,
    private readonly eventsService: EventsService,
    private readonly recordingsService: RecordingsService,
    private readonly reconnectionService: ReconnectionService,
  ) {}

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
    return this.formatCamera(await this.findOwned(userId, id));
  }

  private async findOwned(userId: string, id: string): Promise<Camera> {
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
    const camera = await this.findOwned(userId, id);

    const dataToUpdate: Prisma.CameraUpdateInput = {};

    if (dto.name !== undefined) {
      dataToUpdate.name = dto.name;
    }

    if (dto.connectionConfig != null) {
      let config = dto.connectionConfig;
      if (camera.pluginType === 'ONVIF') {
        const saved = this.readConfig(camera);
        // Only an edit of the existing target may retain undisclosed secrets.
        const targetChanged = [
          'deviceUrl',
          'address',
          'xaddrs',
          'rtspUrl',
          'rtspPort',
          'streamPath',
        ].some((key) => key in config && config[key] !== saved[key]);
        if (!targetChanged) config = { ...saved, ...config };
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
    await this.findOwned(userId, id);

    this.manualDisconnects.delete(id);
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

    return { success: true, id };
  }

  /**
   * Triggers connection via the appropriate plugin and coordinates real-time status updates
   */
  async connect(
    userId: string,
    id: string,
  ): Promise<{
    id: string;
    status: CameraStatusValue;
    lastSeenAt: Date;
    streamSource?: any;
  }> {
    const camera = await this.findOwned(userId, id);
    const now = new Date();

    this.manualDisconnects.delete(id);
    this.reconnectionService.cancelReconnection(id);

    // Plugins can report several states without awaiting persistence. Serialize
    // writes and broadcasts so CONNECTING cannot arrive after ERROR.
    let statusQueue = Promise.resolve();
    let latestStatus: CameraStatusValue | undefined;
    let updatedTime = now;
    const onStatusChange = (newStatus: CameraStatusValue) => {
      // disconnect() persists and broadcasts the final state itself.
      if (newStatus === 'DISCONNECTED' && this.manualDisconnects.has(id))
        return statusQueue;
      if (newStatus === latestStatus) return statusQueue;
      latestStatus = newStatus;
      const timestamp = new Date(
        Math.max(Date.now(), updatedTime.getTime() + 1),
      );
      updatedTime = timestamp;
      statusQueue = statusQueue.then(async () => {
        try {
          await this.prisma.camera.update({
            where: { id },
            data: { status: newStatus as CameraStatus, lastSeenAt: timestamp },
          });
        } catch (err) {
          this.logger.warn(
            `Failed to persist camera status: ${(err as Error).message}`,
          );
        }
        this.reconnectionService.cancelReconnection(id);
        this.eventsService.emitCameraStatus(id, newStatus, timestamp);
      });
      return statusQueue;
    };
    await onStatusChange('CONNECTING');
    try {
      const result = await this.pluginManager.connect(
        id,
        camera.pluginType,
        this.readConfig(camera),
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

    const streamSource = await this.pluginManager.getStreamSource(id);

    return {
      id,
      status: finalStatus,
      lastSeenAt: updatedTime,
      streamSource,
    };
  }

  /**
   * Triggers disconnection via plugin and broadcasts status
   */
  async disconnect(
    userId: string,
    id: string,
  ): Promise<{ id: string; status: CameraStatusValue }> {
    await this.findOwned(userId, id);

    this.manualDisconnects.add(id);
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
    const camera = await this.findOwned(userId, id);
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
    await this.findOwned(userId, id);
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
    await this.findOwned(userId, cameraId);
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
    await this.findOwned(userId, cameraId);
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

  private readConfig(camera: Camera): Record<string, unknown> {
    return this.encryption.decryptConfig(
      camera.connectionConfig as Record<string, unknown>,
    );
  }

  private formatCamera(camera: Camera): FormattedCamera {
    // Camera URLs can contain credentials or vendor tokens in any component.
    // Return only the fields the settings form needs, never the stored object.
    let connectionConfig: Record<string, unknown> = {};
    if (camera.pluginType === 'MOCK') {
      const { simulateIntervalMs, connectDelayMs, simulateError } =
        this.readConfig(camera);
      connectionConfig = { simulateIntervalMs, connectDelayMs, simulateError };
    } else if (camera.pluginType === 'ONVIF') {
      const config = this.readConfig(camera);
      connectionConfig = {
        username: typeof config.username === 'string' ? config.username : '',
        hasPassword: Boolean(config.password),
        hasEndpoint: Boolean(
          config.deviceUrl || config.address || config.xaddrs || config.rtspUrl,
        ),
      };
    }
    return { ...camera, connectionConfig };
  }
}
