import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { Request, Response } from 'express';

@Injectable()
export class RedactionLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const start = Date.now();
    // Never include bodies, query strings, credentials or actual media URLs.
    res.once('finish', () =>
      this.logger.log(
        [
          req.method,
          req.route?.path,
          res.statusCode,
          Date.now() - start + 'ms',
        ].join(' '),
      ),
    );
    return next.handle();
  }
}
