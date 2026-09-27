import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'sqlite',
  schema: './main/shared/db/schema.ts',
  out: './drizzle',
})
