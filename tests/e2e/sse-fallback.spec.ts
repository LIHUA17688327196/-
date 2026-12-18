import { test, expect } from '@playwright/test';
import { fixturePaths } from '../helpers/fixtures.js';
import { addSegmentAt, configureSegment, openApp, uploadFixture, waitForFinished } from './helpers.js';

const fixtures = fixturePaths();

test('when SSE is unavailable the UI degrades to full-snapshot polling without duplicating tasks or losing progress', async ({ page }) => {
  // Force every EventSource connection to fail. The app must detect this, show the banner, poll snapshots and finish normally.
  await page.route('**/api/projects/*/events', (route) => route.abort());
  await openApp(page);
  await expect(page.locator('.connection-banner')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.connection-banner')).toContainText('自动重连');
  await expect(page.locator('.connection-banner')).toContainText('轮询');

  await uploadFixture(page, fixtures.color, '轮询 兜底.mp4');
  await addSegmentAt(page, 0.4);
  await configureSegment(page, 1, { name: '轮询片段', start: 0.4, end: 2.0 });
  await expect(page.locator('.run-state__label')).toHaveText('待运行');

  await page.getByRole('button', { name: '运行流水线' }).click();
  await expect(page.locator('.run-state__label')).toContainText('运行中');
  // Only the poll updates the page now: wait for the completed round without any SSE events.
  await waitForFinished(page, 'success', 60_000);

  // The connection banner remains until the live stream itself recovers.
  await expect(page.locator('.connection-banner')).toBeVisible();
  await expect(page.locator('.delivery-summary')).toContainText('全部完成');
  await expect(page.locator('[data-testid="task-group"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="artifact-row"]')).toHaveCount(1);
  await expect(page.locator('.pipeline-node.status-success')).toHaveCount(4);
  // Repeated full snapshots are idempotent: task count and attempt count did not increase.
  await expect(page.locator('[data-testid="task-group"]')).toHaveCount(1);
  await expect(page.locator('.delivery-task__title p').first()).toContainText('第 1 次尝试');
  await expect(page.getByTestId('zip-download')).toBeVisible();
});
