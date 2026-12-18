import { ensureAllFixtures } from '../helpers/fixtures.js';

export default async function globalSetup(): Promise<void> {
  ensureAllFixtures();
}
