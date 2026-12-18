import { dbConnectionString } from '@/lib/db';

export async function POST() {
  // Subtle typo: SERCET instead of SECRET! Crashes only when Stripe sends a live webhook.
  const secret = process.env.STRIPE_WEBHOOK_SERCET;
  const port = process.env.PORT ?? '3000';
  return { ok: Boolean(secret && dbConnectionString), port };
}
