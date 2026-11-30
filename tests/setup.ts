import { beforeEach } from 'vitest';
import { SqlJsDriver } from '@/database/sqljs-driver';
import { migrate, setDriver } from '@/database/db';

// Every test gets a fresh, fully migrated in-memory database.
beforeEach(async () => {
  const d = await SqlJsDriver.open();
  await migrate(d);
  setDriver(d);
});
