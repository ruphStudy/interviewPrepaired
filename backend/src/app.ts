import express, { Application, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';
import { errorHandler } from './middleware/errorHandler';
import { logger } from './middleware/logger';
import { requestId } from './middleware/requestId';
import { createRateLimitHandler } from './middleware/rateLimitHandler';
import { createRateLimiter } from './middleware/rateLimitStore';
import healthRoutes from './routes/health.routes';
import routes from './routes';
import { env } from './config/environment';

const app: Application = express();

if (env.trustProxy) {
  if (env.trustProxy === 'true') {
    app.set('trust proxy', true);
  } else if (env.trustProxy === 'false') {
    app.set('trust proxy', false);
  } else if (/^\d+$/.test(env.trustProxy)) {
    app.set('trust proxy', parseInt(env.trustProxy, 10));
  } else {
    app.set(
      'trust proxy',
      env.trustProxy.split(',').map((entry) => entry.trim()).filter(Boolean)
    );
  }
}

app.use(helmet());
app.use(requestId);

const corsOrigins = env.corsOrigin
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use(
  cors({
    origin: corsOrigins.length > 1 ? corsOrigins : corsOrigins[0],
    credentials: true,
    // Lets the browser app read how long to wait after an HTTP 429.
    exposedHeaders: ['Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'],
  })
);

// Request logging runs BEFORE the global limiter so rejected (429)
// requests are logged too (BUG-001) — previously they never reached it.
if (env.nodeEnv === 'development') {
  app.use(morgan('dev'));
}
app.use(logger);

// QA-BL-132: shared store in production. If the store is unreachable it degrades to an in-process store with the same
// window/max (still limited per instance, never unlimited — QA-6C2), logged as rate_limit_store_unavailable.
const limiter = createRateLimiter(
  {
    windowMs: env.rateLimitWindowMs,
    max: env.rateLimitMaxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    handler: createRateLimitHandler({ limiter: 'global', message: 'Too many requests.' }),
  },
  { name: 'global', failureMode: 'fallback' }
);
app.use('/api', limiter);

app.use('/api/v1/billing/webhooks/razorpay', express.raw({ type: '*/*', limit: '1mb' }));
app.use('/api/v1/webhooks/email/resend', express.raw({ type: '*/*', limit: '1mb' }));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(compression());

const healthCheck = (_req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    message: 'Server is running',
    timestamp: new Date().toISOString(),
  });
};
app.get('/health', healthCheck);
app.get('/live', healthCheck);
app.use(healthRoutes);

app.use('/api/v1', routes);

app.use((req: Request, res: Response, _next: NextFunction) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.originalUrl} not found`,
  });
});

app.use(errorHandler);

export default app;