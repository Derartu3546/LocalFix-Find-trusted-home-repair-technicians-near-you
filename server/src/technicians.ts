import { Router } from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { db } from './db.js';
import { requireAuth } from './middleware.js';

export const technicians: Router = Router();
export const UPLOAD_DIR = path.resolve('private-uploads');

technicians.use(requireAuth('TECHNICIAN'));

const profileSchema = z.object({
  bio: z.string().trim().max(1000).nullable().default(null),
  area: z.string().trim().min(2),
  latitude: z.number().min(-90).max(90).nullable().default(null),
  longitude: z.number().min(-180).max(180).nullable().default(null),
  yearsExp: z.number().int().min(0).max(60),
  minPrice: z.number().min(0).max(1_000_000),
  maxPrice: z.number().min(0).max(1_000_000),
  isAvailable: z.boolean(),
  categoryIds: z.array(z.string()).min(1),
}).refine((p) => p.minPrice <= p.maxPrice, {
  message: 'minPrice cannot exceed maxPrice',
  path: ['minPrice'],
});

technicians.get('/me', async (req, res) => {
  const profile = await db.technicianProfile.findUnique({
    where: { userId: req.user!.id },
    include: { skills: true },
  });
  res.json(profile);
});

technicians.put('/me', async (req, res) => {
  const { categoryIds, ...data } = profileSchema.parse(req.body);
  const skills = categoryIds.map((id) => ({ id }));
  const userId = req.user!.id;
  await db.technicianProfile.upsert({
    where: { userId },
    create: { ...data, userId, skills: { connect: skills } },
    update: { ...data, skills: { set: skills } },
  });
  // A rejected technician who edits the profile goes back into review
  await db.technicianProfile.updateMany({
    where: { userId, approval: 'REJECTED' },
    data: { approval: 'PENDING' },
  });
  const profile = await db.technicianProfile.findUnique({ where: { userId }, include: { skills: true } });
  res.json(profile);
});

 export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

// Check the file's real content, not the name or type the client sends
export function imageExt(b: Buffer) {
  if (b.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg';
  if (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

technicians.post('/me/proof', upload.single('proof'), async (req, res) => {
  const ext = req.file && imageExt(req.file.buffer);
  if (!req.file || !ext) {
    res.status(400).json({ error: 'Upload a JPEG, PNG or WebP image' });
    return;
  }
  const profile = await db.technicianProfile.findUnique({ where: { userId: req.user!.id } });
  if (!profile) {
    res.status(400).json({ error: 'Create your profile first' });
    return;
  }
  const proofFile = `${randomUUID()}.${ext}`;
  await mkdir(UPLOAD_DIR, { recursive: true });
  await writeFile(path.join(UPLOAD_DIR, proofFile), req.file.buffer);
  await db.technicianProfile.update({
    where: { id: profile.id },
    data: { proofFile, approval: profile.approval === 'SUSPENDED' ? 'SUSPENDED' : 'PENDING' },
  });
  if (profile.proofFile) await unlink(path.join(UPLOAD_DIR, profile.proofFile)).catch(() => {});
  res.json({ message: 'Proof uploaded and waiting for review' });
});