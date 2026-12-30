import { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { User } from './generated/prisma/client.js';
import { env } from './config.js';
import { db } from './db.js';
import { requireAuth } from './middleware.js';

export const auth: Router = Router();

const email = z.string().trim().toLowerCase().email();
const password = z.string().min(8).max(72);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sign = (u: User) => jwt.sign({ id: u.id, v: u.tokenVersion }, env.JWT_SECRET, { expiresIn: '1d' });
const safe = ({ id, name, email, role }: User) => ({ id, name, email, role });

auth.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 30 }));

auth.post('/register', async (req, res) => {
  const { password: plain, ...data } = z.object({
    name: z.string().trim().min(2),
    email,
    password,
    phone: z.string().trim().min(9),
    role: z.enum(['CUSTOMER', 'TECHNICIAN']),
  }).parse(req.body);
  const user = await db.user.create({ data: { ...data, passwordHash: await bcrypt.hash(plain, 12) } });
  res.status(201).json({ token: sign(user), user: safe(user) });
});

auth.post('/login', async (req, res) => {
  const body = z.object({ email, password: z.string() }).parse(req.body);
  const user = await db.user.findUnique({ where: { email: body.email } });
  if (!user?.isActive || !(await bcrypt.compare(body.password, user.passwordHash))) {
    res.status(401).json({ error: 'Wrong email or password' });
    return;
  }
  res.json({ token: sign(user), user: safe(user) });
});

auth.post('/forgot-password', async (req, res) => {
  const body = z.object({ email }).parse(req.body);
  const user = await db.user.findUnique({ where: { email: body.email } });
  if (user) {
    const token = randomBytes(32).toString('hex');
    await db.passwordReset.create({
      data: { userId: user.id, tokenHash: sha(token), expiresAt: new Date(Date.now() + 30 * 60 * 1000) },
    });
    // Development only. Replace with an email before deployment.
    if (process.env.NODE_ENV !== 'production') {
      console.log(`${env.CLIENT_URL}/reset-password?token=${token}`);
    }
  }
  res.json({ message: 'If the account exists, a reset link was sent' });
});

auth.post('/reset-password', async (req, res) => {
  const body = z.object({ token: z.string(), password }).parse(req.body);
  const passwordHash = await bcrypt.hash(body.password, 12);
  const ok = await db.$transaction(async (tx) => {
    const where = { tokenHash: sha(body.token), usedAt: null, expiresAt: { gt: new Date() } };
    const reset = await tx.passwordReset.findFirst({ where });
    if (!reset) return false;
    const claimed = await tx.passwordReset.updateMany({ where, data: { usedAt: new Date() } });
    if (!claimed.count) return false;
    await tx.user.update({
      where: { id: reset.userId },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    });
    return true;
  });
  if (!ok) {
    res.status(400).json({ error: 'Invalid or expired link' });
    return;
  }
  res.json({ message: 'Password updated' });
});

auth.get('/me', requireAuth(), (req, res) => {
  res.json(safe(req.user!));
});
