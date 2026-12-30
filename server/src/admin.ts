import { Router } from 'express';
import path from 'node:path';
import { z } from 'zod';
import { db } from './db.js';
import { requireAuth } from './middleware.js';
import { UPLOAD_DIR } from './technicians.js';

export const admin: Router = Router();
admin.use(requireAuth('ADMIN'));

const id = z.string().min(1);
const categoryName = z.object({ name: z.string().trim().min(2).max(50) });

admin.get('/technicians', async (req, res) => {
  const status = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED']).optional().parse(req.query.status);
  const list = await db.technicianProfile.findMany({
    where: { approval: status },
    include: { skills: true, user: { select: { name: true, email: true, phone: true } } },
  });
  res.json(list);
});

admin.get('/technicians/:id/proof', async (req, res) => {
  const profile = await db.technicianProfile.findUnique({ where: { id: id.parse(req.params.id) } });
  if (!profile?.proofFile) {
    res.status(404).json({ error: 'No proof uploaded' });
    return;
  }
  res.sendFile(path.join(UPLOAD_DIR, profile.proofFile));
});

admin.patch('/technicians/:id', async (req, res) => {
  const body = z.object({
    approval: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED']),
    note: z.string().trim().max(500).optional(),
  }).parse(req.body);
  if (body.approval !== 'APPROVED' && !body.note) {
    res.status(400).json({ error: 'Give a reason' });
    return;
  }
  const profile = await db.technicianProfile.findUniqueOrThrow({ where: { id: id.parse(req.params.id) } });
  if (body.approval === 'APPROVED' && !profile.proofFile) {
    res.status(400).json({ error: 'Proof is required before approval' });
    return;
  }
  const [updated] = await db.$transaction([
    db.technicianProfile.update({
      where: { id: profile.id },
      data: { approval: body.approval, reviewNote: body.note ?? null },
    }),
    db.notification.create({
      data: {
        userId: profile.userId,
        text: `Your profile is now ${body.approval.toLowerCase()}. ${body.note ?? ''}`.trim(),
      },
    }),
  ]);
  res.json(updated);
});

admin.post('/categories', async (req, res) => {
  res.status(201).json(await db.serviceCategory.create({ data: categoryName.parse(req.body) }));
});

admin.patch('/categories/:id', async (req, res) => {
  res.json(await db.serviceCategory.update({
    where: { id: id.parse(req.params.id) },
    data: categoryName.parse(req.body),
  }));
});

admin.delete('/categories/:id', async (req, res) => {
  const category = await db.serviceCategory.findUniqueOrThrow({
    where: { id: id.parse(req.params.id) },
    include: { _count: { select: { technicians: true, requests: true } } },
  });
  if (category._count.technicians || category._count.requests) {
    res.status(409).json({ error: 'Category is in use' });
    return;
  }
  await db.serviceCategory.delete({ where: { id: category.id } });
  res.status(204).end();
});