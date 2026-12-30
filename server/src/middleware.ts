import type { RequestHandler } from 'express';
import type { Role, User } from './generated/prisma/client.js';
import jwt from 'jsonwebtoken';
import { env } from './config.js';
import { db } from './db.js';

declare global {
  namespace Express {
    interface Request { user?: User }
  }
}

export const requireAuth = (...roles: Role[]): RequestHandler => async (req, res, next) => {
  let data: { id: string; v: number };
  try {
    const token = req.headers.authorization?.split(' ')[1] ?? '';
    data = jwt.verify(token, env.JWT_SECRET) as { id: string; v: number };
  } catch {
    res.status(401).json({ error: 'Please log in' });
    return;
  }
  const user = await db.user.findUnique({ where: { id: data.id } });
  if (!user?.isActive || user.tokenVersion !== data.v) {
    res.status(401).json({ error: 'Please log in' });
    return;
  }
  if (roles.length && !roles.includes(user.role)) {
    res.status(403).json({ error: 'Not allowed' });
    return;
  }
  req.user = user;
  next();
};
