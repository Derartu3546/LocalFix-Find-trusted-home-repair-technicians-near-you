import { Router } from 'express';
import { z } from 'zod';
import { db } from './db.js';
import { fail } from './errors.js';
import { requireAuth } from './middleware.js';
import { id, notify, findBooking } from './jobs.js';

export const social: Router = Router();
const text = z.string().trim().min(1).max(1000);
const both = requireAuth('CUSTOMER', 'TECHNICIAN');

social.post('/bookings/:id/review', requireAuth('CUSTOMER'), async (req, res) => {
  const body = z.object({ rating: z.number().int().min(1).max(5), comment: text.optional() }).parse(req.body);
  const booking = await findBooking(id.parse(req.params.id), req.user!);
  if (booking.status !== 'COMPLETED') fail(409, 'Job is not completed');
  const review = await db.review.create({ data: { ...body, bookingId: booking.id } });
  await notify(db, booking.technician.userId, 'You received a new review');
  res.status(201).json(review);
});

social.get('/technicians-reviews/:id', requireAuth(), async (req, res) => {
  res.json(await db.review.findMany({
    where: { booking: { technicianId: id.parse(req.params.id) } },
    select: { rating: true, comment: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  }));
});

social.post('/bookings/:id/complaints', requireAuth('CUSTOMER'), async (req, res) => {
  const body = z.object({ text }).parse(req.body);
  const booking = await findBooking(id.parse(req.params.id), req.user!);
  res.status(201).json(await db.complaint.create({
    data: { text: body.text, bookingId: booking.id, authorId: req.user!.id },
  }));
});

social.get('/complaints', requireAuth('ADMIN'), async (_req, res) => {
  res.json(await db.complaint.findMany({
    include: { author: { select: { name: true, email: true } } },
    orderBy: { createdAt: 'desc' },
  }));
});

social.patch('/complaints/:id', requireAuth('ADMIN'), async (req, res) => {
  const { resolution } = z.object({ resolution: text }).parse(req.body);
  const complaint = await db.complaint.update({
    where: { id: id.parse(req.params.id) }, data: { resolution, status: 'RESOLVED' },
  });
  await notify(db, complaint.authorId, `Complaint resolved: ${resolution}`);
  res.json(complaint);
});

social.get('/bookings/:id/messages', both, async (req, res) => {
  const booking = await findBooking(id.parse(req.params.id), req.user!);
  res.json(await db.message.findMany({ where: { bookingId: booking.id }, orderBy: { createdAt: 'asc' } }));
});

social.post('/bookings/:id/messages', both, async (req, res) => {
  const body = z.object({ text }).parse(req.body);
  const booking = await findBooking(id.parse(req.params.id), req.user!);
  if (!['ACCEPTED', 'IN_PROGRESS', 'COMPLETED'].includes(booking.status)) fail(409, 'Chat opens after acceptance');
  const message = await db.message.create({
    data: { text: body.text, bookingId: booking.id, senderId: req.user!.id },
  });
  const other = req.user!.role === 'CUSTOMER' ? booking.technician.userId : booking.request.customerId;
  await notify(db, other, 'You have a new message');
  res.status(201).json(message);
});

social.get('/notifications', requireAuth(), async (req, res) => {
  res.json(await db.notification.findMany({
    where: { userId: req.user!.id }, orderBy: { createdAt: 'desc' }, take: 50,
  }));
});

social.patch('/notifications/:id/read', requireAuth(), async (req, res) => {
  const done = await db.notification.updateMany({
    where: { id: id.parse(req.params.id), userId: req.user!.id }, data: { read: true },
  });
  if (!done.count) fail(404, 'Not found');
  res.status(204).end();
});