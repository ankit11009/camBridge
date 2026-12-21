import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { randomBytes } from 'crypto';
import { AppModule } from '../src/app.module';
import { corsOptions } from '../src/common/cors.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { PluginManagerService } from '../src/plugins/plugin-manager.service';
import { StreamingService } from '../src/streaming/streaming.service';
import { FfmpegService } from '../src/streaming/ffmpeg.service';

describe('Streaming & HLS Delivery (e2e)', () => {
  let app: INestApplication;
  let dir: string;
  let jwt: JwtService;
  const id = 'e2e-stream-test-camera';
  const base = `/streams/${id}/`;
  const source = `/cameras/${id}/stream`;
  const origin = 'http://localhost:5173';
  let playbackKey: Buffer;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(tmpdir(), 'cambridge-stream-'));
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({
        camera: {
          findFirst: ({ where }: { where: { id: string; ownerId: string } }) =>
            where.id === id && where.ownerId === 'owner' ? { id } : null,
        },
      })
      .overrideProvider(FfmpegService)
      .useValue({
        getProcessInfo: () => ({ playbackKey, outputDir: dir }),
      })
      .compile();
    app = module.createNestApplication();
    app.enableCors(corsOptions);
    await app.init();
    jwt = new JwtService({
      secret: app
        .get(ConfigService)
        .get('JWT_ACCESS_SECRET', 'default_access_secret_for_dev_only'),
    });
    const streaming = app.get(StreamingService);
    jest
      .spyOn(app.get(PluginManagerService), 'getStreamSource')
      .mockResolvedValue(streaming.getStreamSource(id));
    fs.writeFileSync(
      path.join(dir, 'stream.m3u8'),
      '#EXTM3U\n#EXTINF:1,\nstream0.ts\n',
    );
    fs.writeFileSync(
      path.join(dir, 'stream0.ts'),
      Buffer.from([0x47, 0x40, 0x00, 0x10]),
    );
    fs.writeFileSync(path.join(dir, 'other.json'), '{}');
  });

  beforeEach(() => {
    playbackKey = randomBytes(32);
  });

  afterAll(async () => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    await app.close();
  });

  function asUser(user: string) {
    return request(app.getHttpServer())
      .get(source)
      .set('Authorization', `Bearer ${jwt.sign({ sub: user })}`);
  }

  async function getCookie() {
    const response = await asUser('owner')
      .expect(200)
      .expect('Cache-Control', /no-store/);
    expect(response.body.streamSource.url).toBe(base + 'stream.m3u8');
    const cookie = response.headers['set-cookie'][0];
    expect(cookie).toContain(`Path=${base}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Max-Age=120');
    return cookie.split(';')[0];
  }

  it('requires the owner for cookie issuance', async () => {
    await request(app.getHttpServer()).get(source).expect(401);
    const denied = await asUser('other').expect(404);
    expect(denied.headers['set-cookie']).toBeUndefined();
  });

  it.each(['stream.m3u8', 'stream0.ts'])(
    'requires playback access for %s',
    async (file) => {
      const http = request(app.getHttpServer());
      await http.get(base + file).expect(401);
      await http
        .get(base + file)
        .set('Cookie', 'cambridge_hls=invalid')
        .expect(401);
      const cookie = await getCookie();
      await http
        .get('/streams/other/' + file)
        .set('Cookie', cookie)
        .expect(401);
      playbackKey = randomBytes(32);
      await http
        .get(base + file)
        .set('Cookie', cookie)
        .expect(401);
    },
  );

  it('expires old playback access and accepts a renewed cookie', async () => {
    const cookie = await getCookie();
    const now = Date.now();
    const time = jest.spyOn(Date, 'now').mockReturnValue(now + 121000);
    try {
      const http = request(app.getHttpServer());
      await http
        .get(base + 'stream0.ts')
        .set('Cookie', cookie)
        .expect(401);
      await http
        .get(base + 'stream0.ts')
        .set('Cookie', await getCookie())
        .expect(200);
    } finally {
      time.mockRestore();
    }
  });

  it('serves the playlist and segment with credentials and no shared caching', async () => {
    const cookie = await getCookie();
    const http = request(app.getHttpServer());
    const response = await http
      .get(base + 'stream.m3u8')
      .set('Cookie', cookie)
      .set('Origin', origin)
      .expect(200)
      .expect('Content-Type', /application\/vnd\.apple\.mpegurl/)
      .expect('Access-Control-Allow-Origin', origin)
      .expect('Access-Control-Allow-Credentials', 'true')
      .expect('Cache-Control', /private, no-store/);
    expect(response.text).toContain('stream0.ts');
    await http
      .get(base + 'stream0.ts')
      .set('Cookie', cookie)
      .expect(200)
      .expect('Content-Type', /video\/mp2t/)
      .expect('Cache-Control', /private, no-store/);
  });

  it('rejects missing segments, nested paths and unrelated files', async () => {
    const cookie = await getCookie();
    for (const file of ['stream42.ts', 'nested%2Fstream0.ts', 'other.json']) {
      await request(app.getHttpServer())
        .get(base + file)
        .set('Cookie', cookie)
        .expect(404);
    }
  });
});
