import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // Em build (`prisma generate`) DATABASE_URL pode não existir; em migrate vem do ambiente.
  datasource: {
    url: process.env.DATABASE_URL ?? '',
  },
});
