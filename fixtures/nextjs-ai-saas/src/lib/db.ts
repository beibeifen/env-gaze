import 'server-only';

export interface UserRecord {
  id: string;
  email: string;
}

export const dbConnectionString = process.env.DATABASE_URL;
