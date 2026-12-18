import fs from 'node:fs';
import { expect, type Page, type Response } from '@playwright/test';

export async function openApp(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.pipeline-node')).toHaveCount(4);
  await expect(page.locator('.run-state__label')).toBeVisible();
}

export function captureProjectCreation(page: Page): Promise<Response> {
  return page.waitForResponse(
    (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/projects',
  );
}

export async function uploadFixture(page: Page, filePath: string, displayName: string, mimeType = 'video/mp4'): Promise<void> {
  await page.getByTestId('asset-file-input').setInputFiles({
    name: displayName,
    mimeType,
    buffer: fs.readFileSync(filePath),
  });
  await expect(page.locator('.timeline')).toBeVisible({ timeout: 40_000 });
  await expect(page.locator('.pipeline-node').filter({ hasText: '素材导入' })).toContainText('本地素材已导入');
}

export async function seekToSeconds(page: Page, seconds: number): Promise<void> {
  const duration = await page.locator('.preview-frame video').evaluate((element) => (element as HTMLVideoElement).duration);
  expect(Number.isFinite(duration)).toBe(true);
  const box = await page.locator('.timeline-scale').boundingBox();
  if (!box) throw new Error('Timeline scale is not visible');
  const ratio = Math.min(0.995, Math.max(0.002, seconds / duration));
  await page.mouse.click(box.x + box.width * ratio, box.y + 20);
  await page.waitForTimeout(120);
}

export async function selectNode(page: Page, name: string): Promise<void> {
  await page.locator('.pipeline-node').filter({ hasText: name }).click();
}

export async function addSegmentAt(page: Page, seconds: number): Promise<void> {
  await seekToSeconds(page, seconds);
  const addButton = page.locator('.timeline').getByRole('button', { name: '添加片段' });
  await addButton.click();
  await page.waitForTimeout(180);
}

function pad(index: number): string {
  return String(index).padStart(2, '0');
}

export async function commitSegmentName(page: Page, index: number, name: string): Promise<void> {
  const input = page.getByLabel(`片段 ${pad(index)} 名称`);
  if ((await input.inputValue()) === name) return;
  const responsePromise = page.waitForResponse(
    (response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname.includes(`/segments/`),
    { timeout: 8000 },
  );
  await input.fill(name);
  await input.press('Enter');
  await responsePromise;
  await page.waitForTimeout(100);
}

export async function commitSegmentTime(page: Page, index: number, field: '入点' | '出点', seconds: number): Promise<void> {
  const label = `片段 ${pad(index)} ${field}（秒）`;
  const input = page.getByLabel(label);
  const current = Number(await input.inputValue());
  if (Math.abs(current - seconds) < 0.004) return;
  const responsePromise = page.waitForResponse(
    (response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname.includes(`/segments/`),
    { timeout: 8000 },
  );
  await input.fill(String(seconds));
  await input.press('Enter');
  await responsePromise;
  await page.waitForTimeout(100);
}

export async function configureSegment(
  page: Page,
  index: number,
  values: { name: string; start: number; end: number },
): Promise<void> {
  await commitSegmentName(page, index, values.name);
  await commitSegmentTime(page, index, '入点', values.start);
  await commitSegmentTime(page, index, '出点', values.end);
}

export async function addOptionalNode(page: Page, type: 'output' | 'audio'): Promise<void> {
  await page.getByTestId(`add-node-${type}`).click();
  await expect(page.locator('.inspector__title h2')).toContainText(type === 'output' ? '输出规格' : '提取音频');
}

export async function chooseRadio(page: Page, testId: string): Promise<void> {
  const input = page.getByTestId(testId);
  await input.click({ force: true });
  await expect(input).toBeChecked();
  await page.waitForTimeout(180);
}

export async function waitForFinished(page: Page, status: 'success' | 'partial_failure' | 'failed' = 'success', timeout = 120_000): Promise<void> {
  await expect(page.locator(`.run-state--${status}`)).toBeVisible({ timeout });
  await expect(page.locator('.run-state__label')).not.toHaveText(/运行中/);
}

export async function assertNoValidationErrors(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="segment-card"] .segment-card__error')).toHaveCount(0);
  await expect(page.locator('.run-state__label')).not.toHaveText('配置待修正');
}
