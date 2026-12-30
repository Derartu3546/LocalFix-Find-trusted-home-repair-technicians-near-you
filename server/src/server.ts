import express, { type ErrorRequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { env } from './config.js';
import { auth } from './auth.js';
import { MulterError } from 'multer';
import { technicians } from './technicians.js';
import { admin } from './admin.js';
import { db } from './db.js';
import { jobs, expirePending } from './jobs.js';
import { social } from './social.js';
import { HttpError } from './errors.js';


const app = express();
app.use(helmet(), cors({ origin: env.CLIENT_URL }), express.json({ limit: '100kb' }));
app.use('/api/auth', auth);
app.use('/api/technicians', technicians);
app.use('/api/admin', admin);
app.get('/api/categories', async (_req, res) => {
  res.json(await db.serviceCategory.findMany({ orderBy: { name: 'asc' } }));
});
app.use('/api', jobs);
app.use('/api', social);
setInterval(() => expirePending().catch(console.error), 5 * 60_000);


const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: err.issues });
  } else if (err instanceof MulterError) {
    res.status(400).json({ error: err.message });
  } else if (err.code === 'P2002') {
    res.status(409).json({ error: 'Already exists' });
  } else if (err.code === 'P2025') {
    res.status(404).json({ error: 'Not found' });
  } 
    else if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
  } else if (err.code === 'P2034') {
    res.status(409).json({ error: 'Someone else changed this. Try again.' });
  }
  else {
    console.error(err);
    res.status(err.status || 500).json({ error: 'Something went wrong' });
  }
};
app.use(onError);

app.listen(env.PORT, () => console.log(`LocalFix API on port ${env.PORT}`));