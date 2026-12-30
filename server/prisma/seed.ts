import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is not set');
}
const adapter = new PrismaPg({ connectionString });
const db = new PrismaClient({ adapter });
const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (!ADMIN_EMAIL || !ADMIN_PASSWORD) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD');
const email = ADMIN_EMAIL.trim().toLowerCase();

for (const name of ['Plumbing', 'Electrical', 'Appliance Repair', 'TV Installation', 'Carpentry', 'Painting']) {
  await db.serviceCategory.upsert({ where: { name }, update: {}, create: { name } });
}
await db.user.upsert({
  where: { email },
  update: {},
  create: {
    name: 'Admin', phone: '-', role: 'ADMIN', email,
    passwordHash: await bcrypt.hash(ADMIN_PASSWORD, 12),
  },
});
await db.$disconnect();
