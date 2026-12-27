import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventsGateway } from './events.gateway';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    private readonly gateway: EventsGateway,
    private readonly prisma: PrismaService,
  ) {}

  emitCameraStatus(
    cameraId: string,
    status: string,
    lastSeenAt?: string | Date | null,
  ) {
    this.logger.log(`Emitting camera:status for ${cameraId} -> ${status}`);

    this.recordAndEmitEvent(cameraId, 'STATUS', { status, lastSeenAt }).catch(
      (err) => {
        this.logger.debug(
          `Status event recording skipped: ${(err as Error).message}`,
        );
      },
    );
  }

  async recordAndEmitEvent(
    cameraId: string,
    type: 'STATUS' | 'MOTION' | 'DETECTION',
    payload: unknown,
  ) {
    let savedEvent = null;
    try {
      savedEvent = await this.prisma.event.create({
        include: { camera: { select: { ownerId: true } } },
        data: {
          cameraId,
          type,
          payload: (payload ?? {}) as any,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Could not persist event for camera ${cameraId}: ${(err as Error).message}`,
      );
    }

    if (!savedEvent)
      throw new ServiceUnavailableException('Unable to save camera event');
    const { camera, ...event } = savedEvent;
    if (camera) {
      if (type === 'STATUS') {
        const status = payload as { status: string; lastSeenAt?: Date };
        this.gateway.broadcastCameraStatus(
          camera.ownerId,
          cameraId,
          status.status,
          status.lastSeenAt,
        );
      }
      this.gateway.broadcastCameraEvent(
        camera.ownerId,
        cameraId,
        type,
        payload,
        event.createdAt,
      );
    }
    return event;
  }

  async getEvents(
    cameraId: string,
    limit = 50,
    type?: 'STATUS' | 'MOTION' | 'DETECTION',
    search?: string,
    startDate?: Date | string,
    endDate?: Date | string,
  ) {
    const where: any = { cameraId };
    if (type) {
      where.type = type;
    }
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) {
        where.createdAt.gte = new Date(startDate);
      }
      if (endDate) {
        where.createdAt.lte = new Date(endDate);
      }
    }
    const events = await this.prisma.event.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(1, limit), 100),
    });

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      return events.filter((ev) => {
        const payloadStr = JSON.stringify(ev.payload || {}).toLowerCase();
        return ev.type.toLowerCase().includes(q) || payloadStr.includes(q);
      });
    }

    return events;
  }
}
