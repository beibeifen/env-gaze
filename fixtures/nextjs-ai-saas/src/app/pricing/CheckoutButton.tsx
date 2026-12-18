'use client';

export function CheckoutButton() {
  // CRITICAL BLUNDER: Developer prefixed a secret key with NEXT_PUBLIC_ so React could read it!
  const stripeKey = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY;
  return `Checkout initialized (${Boolean(stripeKey)})`;
}
