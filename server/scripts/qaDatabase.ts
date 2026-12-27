/** The first import of every test that changes data: it ends the test unless the database is a local QA one. */
import { assertQaDatabaseUrl } from "../../qa/env/safety.mjs";

try {
  assertQaDatabaseUrl(process.env.DATABASE_URL);
} catch (error) {
  throw new Error(`This test changes data and runs only on a local QA database in DATABASE_URL: ${(error as Error).message}`);
}
