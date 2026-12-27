import { PrismaClient, PluginType, CameraStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient();

async function main() {
  const email = process.env.DEMO_EMAIL?.trim().toLowerCase();
  const password = process.env.DEMO_PASSWORD;
  if (process.env.NODE_ENV === 'production' || !email || !password || password.length < 10) {
    throw new Error('Seeding requires a development environment and explicit DEMO_EMAIL and DEMO_PASSWORD');
  }
  const passwordHash = await bcrypt.hash(password, 12);

  const user = await prisma.user.upsert({
    where: { email },
    update: {},
    create: { email, passwordHash },
  });

  await prisma.camera.upsert({
    where: { id: 'seed-mock-camera-0001' },
    update: {},
    create: {
      id: 'seed-mock-camera-0001',
      ownerId: user.id,
      name: 'Front Door (Mock)',
      pluginType: PluginType.MOCK,
      connectionConfig: { simulateIntervalMs: 5000 },
      status: CameraStatus.UNKNOWN,
    },
  });

  console.log('Seed complete.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
