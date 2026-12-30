import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { JobStatus, Prisma, User } from './generated/prisma/client.js';
import { db } from './db.js';
import { fail } from './errors.js';
import { requireAuth } from './middleware.js';
import { UPLOAD_DIR, upload, imageExt } from './technicians.js';

export const jobs: Router = Router();
export const id = z.string().min(1);
const reason = z.string().trim().min(3).max(500);

export const notify = (tx: Prisma.TransactionClient, userId: string, text: string) =>
  tx.notification.create({ data: { userId, text } });

// Unanswered bookings expire after 24 hours
export async function expirePending() {
  const old = await db.booking.findMany({
    where: { status: 'PENDING', createdAt: { lt: new Date(Date.now() - 24 * 3600_000) } },
    include: { request: true },
  });
  for (const b of old) {
    await db.$transaction(async (tx) => {
      const done = await tx.booking.updateMany({
        where: { id: b.id, status: 'PENDING' }, data: { status: 'EXPIRED' },
      });
      if (done.count) await notify(tx, b.request.customerId, 'No reply in 24 hours. Choose another technician.');
    });
  }
}

jobs.get('/search', requireAuth('CUSTOMER'), async (req, res) => {
  const q = z.object({
    categoryId: id.optional(),
    area: z.string().trim().optional(),
    minRating: z.coerce.number().min(0).max(5).default(0),
  }).parse(req.query);
  const found = await db.technicianProfile.findMany({
    where: {
      approval: 'APPROVED',
      isAvailable: true,
      user: { isActive: true },
      skills: q.categoryId ? { some: { id: q.categoryId } } : undefined,
      area: q.area ? { contains: q.area, mode: 'insensitive' } : undefined,
    },
    include: {
      user: { select: { name: true } },
      skills: true,
      bookings: { where: { review: { isNot: null } }, select: { review: { select: { rating: true } } } },
    },
  });
  const list = found.map((t) => {
    const ratings = t.bookings.map((b) => b.review!.rating);
    const rating = ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : 0;
    return {
      id: t.id, name: t.user.name, bio: t.bio, area: t.area, yearsExp: t.yearsExp,
      minPrice: t.minPrice, maxPrice: t.maxPrice, skills: t.skills, rating, reviews: ratings.length,
    };
  });
  res.json(list.filter((t) => t.rating >= q.minRating).sort((a, b) => b.rating - a.rating));
});

jobs.post('/requests', requireAuth('CUSTOMER'), async (req, res) => {
  const data = z.object({
    categoryId: id,
    description: z.string().trim().min(10).max(2000),
    address: z.string().trim().min(3),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    preferredAt: z.coerce.date().refine((d) => d > new Date(), 'Choose a future time'),
  }).parse(req.body);
  res.status(201).json(await db.serviceRequest.create({ data: { ...data, customerId: req.user!.id } }));
});

jobs.get('/requests', requireAuth('CUSTOMER'), async (req, res) => {
  await expirePending();
  res.json(await db.serviceRequest.findMany({
    where: { customerId: req.user!.id },
    include: { category: true, bookings: true },
    orderBy: { createdAt: 'desc' },
  }));
});

jobs.post('/requests/:id/photo', requireAuth('CUSTOMER'), upload.single('photo'), async (req, res) => {
  const request = await db.serviceRequest.findFirst({
    where: { id: id.parse(req.params.id), customerId: req.user!.id },
  });
  if (!request) fail(404, 'Request not found');
  const ext = req.file ? imageExt(req.file.buffer) : null;
  if (!ext) fail(400, 'Upload a JPEG, PNG or WebP image');
  const photoFile = `${randomUUID()}.${ext}`;
  await mkdir(UPLOAD_DIR, { recursive: true });
  await writeFile(path.join(UPLOAD_DIR, photoFile), req.file!.buffer);
  await db.serviceRequest.update({ where: { id: request.id }, data: { photoFile } });
  res.json({ message: 'Photo saved' });
});

jobs.get('/requests/:id/photo', requireAuth('CUSTOMER', 'TECHNICIAN'), async (req, res) => {
  const me = req.user!.id;
  const request = await db.serviceRequest.findFirst({
    where: {
      id: id.parse(req.params.id),
      OR: [
        { customerId: me },
        { bookings: { some: { technician: { userId: me }, status: { in: ['PENDING', 'ACCEPTED', 'IN_PROGRESS'] } } } },
      ],
    },
  });
  if (!request?.photoFile) fail(404, 'No photo');
  res.sendFile(path.join(UPLOAD_DIR, request.photoFile));
});

jobs.post('/requests/:id/bookings', requireAuth('CUSTOMER'), async (req, res) => {
  const body = z.object({
    technicianId: id,
    startsAt: z.coerce.date().optional(),
    hours: z.number().min(0.5).max(12).default(2),
  }).parse(req.body);
  await expirePending();
  const booking = await db.$transaction(async (tx) => {
    const request = await tx.serviceRequest.findFirst({
      where: { id: id.parse(req.params.id), customerId: req.user!.id },
      include: { bookings: true },
    });
    if (!request) fail(404, 'Request not found');
    if (request.bookings.some((b) => ['PENDING', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED'].includes(b.status)))
      fail(409, 'This request already has a booking');
    const tech = await tx.technicianProfile.findFirst({
      where: {
        id: body.technicianId, approval: 'APPROVED', isAvailable: true, user: { isActive: true },
        skills: { some: { id: request.categoryId! } },
      },
    });
    if (!tech) fail(400, 'Technician is not available for this service');
    const startsAt = body.startsAt ?? request.preferredAt;
    if (startsAt <= new Date()) fail(400, 'Choose a future time');
    const endsAt = new Date(startsAt.getTime() + body.hours * 3600_000);
    await notify(tx, tech.userId, 'You have a new booking request');
    return tx.booking.create({ data: { requestId: request.id, technicianId: tech.id, startsAt, endsAt } });
  }, { isolationLevel: 'Serializable' });
  res.status(201).json(booking);
});

jobs.get('/bookings', requireAuth('CUSTOMER', 'TECHNICIAN'), async (req, res) => {
  await expirePending();
  const me = req.user!;
  const list = await db.booking.findMany({
    where: me.role === 'CUSTOMER' ? { request: { customerId: me.id } } : { technician: { userId: me.id } },
    include: {
      request: { include: { category: true, customer: { select: { name: true, phone: true } } } },
      technician: { select: { area: true, user: { select: { name: true, phone: true } } } },
    },
    orderBy: { createdAt: 'desc' },
  });
  // Contact details stay hidden until the technician accepts
  res.json(list.map((b) => {
    if (['ACCEPTED', 'IN_PROGRESS', 'COMPLETED'].includes(b.status)) return b;
    const { address, latitude, longitude, customer, ...request } = b.request;
    return {
      ...b,
      request: me.role === 'CUSTOMER' ? b.request : { ...request, customer: { name: customer.name } },
      technician: { area: b.technician.area, user: { name: b.technician.user.name } },
    };
  }));
});

export async function findBooking(bookingId: string, user: User) {
  const booking = await db.booking.findUnique({
    where: { id: bookingId }, include: { request: true, technician: true },
  });
  if (!booking || ![booking.request.customerId, booking.technician.userId].includes(user.id))
    fail(404, 'Booking not found');
  return booking;
}

jobs.post('/bookings/:id/:action', requireAuth('CUSTOMER', 'TECHNICIAN'), async (req, res, next) => {
  const parsed = z.enum(['accept', 'decline', 'start', 'complete', 'confirm', 'cancel']).safeParse(req.params.action);
  if (!parsed.success) return next(); // lets /messages, /review and /complaints through
  const action = parsed.data;
  await expirePending();
  const me = req.user!;
  const booking = await findBooking(id.parse(req.params.id), me);
  if (action === 'confirm' && me.role !== 'CUSTOMER') fail(403, 'Only the customer can confirm');
  if (!['confirm', 'cancel'].includes(action) && me.role !== 'TECHNICIAN') fail(403, 'Only the technician can do this');
  if (['accept', 'start'].includes(action) && booking.technician.approval !== 'APPROVED') fail(403, 'Profile not approved');

  const rules: Record<typeof action, { from: JobStatus[]; data: Prisma.BookingUpdateManyMutationInput }> = {
    accept: { from: ['PENDING'], data: { status: 'ACCEPTED' } },
    decline: { from: ['PENDING'], data: { status: 'DECLINED' } },
    start: { from: ['ACCEPTED'], data: { status: 'IN_PROGRESS' } },
    complete: { from: ['IN_PROGRESS'], data: { status: 'COMPLETED' } },
    confirm: { from: ['COMPLETED'], data: { confirmedAt: new Date() } },
    cancel: { from: ['PENDING', 'ACCEPTED'], data: { status: 'CANCELLED' } },
  };
  const { from, data } = rules[action];
  if (action === 'complete')
    data.agreedPrice = z.object({ agreedPrice: z.number().min(0).max(1_000_000) }).parse(req.body ?? {}).agreedPrice;
  if (action === 'cancel') data.cancelReason = z.object({ reason }).parse(req.body ?? {}).reason;

  await db.$transaction(async (tx) => {
    if (action === 'accept') {
      const clash = await tx.booking.findFirst({
        where: {
          technicianId: booking.technicianId, status: { in: ['ACCEPTED', 'IN_PROGRESS'] },
          startsAt: { lt: booking.endsAt }, endsAt: { gt: booking.startsAt },
        },
      });
      if (clash) fail(409, 'You already have a job at this time');
    }
    const done = await tx.booking.updateMany({
      where: { id: booking.id, status: { in: from }, ...(action === 'confirm' && { confirmedAt: null }) },
      data,
    });
    if (!done.count) fail(409, `Cannot ${action} this booking now`);
    const other = me.role === 'CUSTOMER' ? booking.technician.userId : booking.request.customerId;
    await notify(tx, other, `Booking update: ${action}`);
  }, { isolationLevel: 'Serializable' });
  res.json(await db.booking.findUnique({ where: { id: booking.id } }));
});
