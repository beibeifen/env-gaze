'use client';

// SAFE: TypeScript `import type` is erased at compile time — env-gaze knows this does NOT leak DATABASE_URL!
import type { UserRecord } from '@/lib/db';

export function renderUserEmail(user: UserRecord): string {
  return user.email;
}
