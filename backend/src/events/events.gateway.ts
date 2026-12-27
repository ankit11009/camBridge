import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayInit,
} from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Server } from 'socket.io';
import { corsOptions } from '../common/cors.config';

@WebSocketGateway({ cors: corsOptions })
export class EventsGateway implements OnGatewayInit {
  @WebSocketServer() server!: Server;
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  afterInit(server: Server) {
    // Clients cannot grant themselves access by subscribing to a camera ID.
    server.use(async (client, next) => {
      try {
        const payload = await this.jwt.verifyAsync(
          client.handshake.auth?.token,
          {
            secret: this.config.get(
              'JWT_ACCESS_SECRET',
              'default_access_secret_for_dev_only',
            ),
            algorithms: ['HS256'],
          },
        );
        if (!payload.sub || !Number.isFinite(payload.exp)) throw new Error();
        client.data.ownerId = payload.sub;
        client.data.expiry = payload.exp * 1000;
        next();
      } catch {
        next(new Error('Authentication required'));
      }
    });
    server.on('connection', (client) => {
      client.join('owner:' + client.data.ownerId);
      const timer = setTimeout(
        () => client.disconnect(true),
        Math.max(0, client.data.expiry - Date.now()),
      );
      timer.unref();
      client.once('disconnect', () => clearTimeout(timer));
    });
  }

  broadcastCameraStatus(
    ownerId: string,
    cameraId: string,
    status: string,
    lastSeenAt?: string | Date | null,
  ) {
    this.server?.to('owner:' + ownerId).emit('camera:status', {
      cameraId,
      status,
      lastSeenAt: new Date(lastSeenAt ?? Date.now()).toISOString(),
    });
  }

  broadcastCameraEvent(
    ownerId: string,
    cameraId: string,
    type: string,
    payload: unknown,
    createdAt: Date,
  ) {
    this.server?.to('owner:' + ownerId).emit('camera:event', {
      cameraId,
      type,
      payload,
      createdAt: createdAt.toISOString(),
    });
  }
}
