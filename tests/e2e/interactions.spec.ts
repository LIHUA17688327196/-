import { test, expect } from '@playwright/test';
import { fixturePaths } from '../helpers/fixtures.js';
import {
  addOptionalNode,
  addSegmentAt,
  assertNoValidationErrors,
  commitSegmentTime,
  configureSegment,
  openApp,
  seekToSeconds,
  selectNode,
  uploadFixture,
} from './helpers.js';

const fixtures = fixturePaths();

test.describe('链接失败兜底、时间轴编辑、键盘可达与删除确认', () => {
  test('experimental link rejection is readable and offers a direct switch to the always-available local file path', async ({ page }) => {
    await openApp(page);
    await expect(page.getByText('网页链接解析属于尽力支持；演示请优先使用本地文件。')).toBeVisible();
    await page.getByRole('tab', { name: /网页链接/ }).click();
    await expect(page.locator('#video-url-input')).toBeVisible();
    await expect(page.locator('.url-rules')).toContainText('自动拒绝 localhost、内网地址、私网重定向与 file://');
    await page.locator('#video-url-input').fill('http://localhost:8793/video.mp4');
    await page.getByTestId('import-url-button').click();
    const error = page.getByTestId('import-error');
    await expect(error).toBeVisible();
    await expect(error).toContainText('没有导入成功');
    await expect(error).toContainText('localhost');
    await expect(error).toContainText('本地文件');
    await expect(error).not.toContainText('成功导入');
    await expect(page.getByTestId('switch-local')).toBeVisible();

    await page.getByTestId('switch-local').click();
    await expect(page.getByTestId('local-dropzone')).toBeVisible();
    await expect(page.getByTestId('local-dropzone')).toBeFocused();
    await expect(page.getByTestId('import-error')).toHaveCount(0);
    await expect(page.getByText('网页链接解析属于尽力支持；演示请优先使用本地文件。')).toBeVisible();

    await uploadFixture(page, fixtures.color, '本地 兜底.mp4');
    await expect(page.locator('.timeline')).toBeVisible();
    await expect(page.locator('.pipeline-node').filter({ hasText: '解析与预览' })).toContainText('640×360');
    await selectNode(page, '解析与预览');
    await expect(page.locator('.inspector')).toContainText('640×360');
    await expect(page.locator('.inspector')).toContainText('30 fps');
    await expect(page.locator('.inspector')).toContainText('有音轨');
  });

  test('plays/pauses the real preview, seeks, sets in/out, drags a handle, locates overlap errors, enforces min length and confirms asset removal', async ({ page }) => {
    await openApp(page);
    await uploadFixture(page, fixtures.color, '交互 样片.mp4');
    await expect(page.locator('.filmstrip img')).toHaveCount(12);
    const preview = page.locator('.preview-frame video');
    await expect.poll(async () => preview.evaluate((element) => (element as HTMLVideoElement).readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);

    // Real playback advances currentTime; pause stops it.
    await expect(page.locator('.transport__time')).toContainText('/ 00:08');
    await page.locator('.transport__play').click();
    await expect.poll(async () => preview.evaluate((element) => (element as HTMLVideoElement).currentTime), { timeout: 6000 }).toBeGreaterThan(0.25);
    await page.locator('.transport__play').click();
    const pausedAt = await preview.evaluate((element) => (element as HTMLVideoElement).currentTime);
    await page.waitForTimeout(280);
    const stillAt = await preview.evaluate((element) => (element as HTMLVideoElement).currentTime);
    expect(Math.abs(stillAt - pausedAt)).toBeLessThan(0.08);

    await addSegmentAt(page, 0.4);
    await configureSegment(page, 1, { name: '键盘片段', start: 0.4, end: 2.0 });
    await assertNoValidationErrors(page);
    await expect(page.locator('.segment-block.is-selected')).toContainText('键盘片段');

    // Use the playhead to set the in point, then create a too-short interval and see a located error.
    await seekToSeconds(page, 0.95);
    await page.getByRole('button', { name: '设为入点' }).click();
    await expect.poll(async () => Number(await page.getByLabel('片段 01 入点（秒）').inputValue())).toBeGreaterThan(0.8);
    await seekToSeconds(page, 1.2);
    await page.getByRole('button', { name: '设为出点' }).click();
    const shortError = page.locator('[data-testid="segment-card"] .segment-card__error');
    await expect(shortError.first()).toContainText('少于最小时长');
    await expect(page.locator('.run-state__label')).toHaveText('配置待修正');
    await expect(page.getByRole('button', { name: '运行流水线' })).toBeDisabled();
    await expect(page.getByLabel('片段 01 出点（秒）')).toHaveAttribute('aria-invalid', 'true');

    // Numeric keyboard editing repairs the interval.
    await commitSegmentTime(page, 1, '入点', 0.4);
    await commitSegmentTime(page, 1, '出点', 2.0);
    await assertNoValidationErrors(page);

    // Drag the selected interval's end handle to change its out point.
    await page.locator('.segment-block').first().click();
    const handle = page.locator('.segment-block.is-selected .segment-handle--end');
    await expect(handle).toBeVisible();
    const handleBox = await handle.boundingBox();
    if (!handleBox) throw new Error('end handle is not visible');
    const dragResponse = page.waitForResponse(
      (response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname.includes('/segments/'),
      { timeout: 8000 },
    );
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 42, handleBox.y + handleBox.height / 2, { steps: 7 });
    await page.mouse.up();
    await dragResponse;
    await expect.poll(async () => Number(await page.getByLabel('片段 01 出点（秒）').inputValue())).toBeGreaterThan(2.05);
    await commitSegmentTime(page, 1, '出点', 2.0);
    await assertNoValidationErrors(page);

    // Adding another interval that overlaps the current one flags both cards and disables Run.
    await addSegmentAt(page, 1.0);
    await expect(page.locator('[data-testid="segment-card"]')).toHaveCount(2);
    await expect(page.locator('.segment-card.has-error')).toHaveCount(2);
    await expect(page.locator('.segment-card__error').filter({ hasText: '重叠' })).toHaveCount(2);
    await expect(page.locator('.run-state__label')).toHaveText('配置待修正');
    await expect(page.getByRole('button', { name: '运行流水线' })).toBeDisabled();
    await expect(page.locator('.segment-block.has-error')).toHaveCount(2);

    // Delete the overlapping interval; the remaining one becomes valid again.
    await page.getByRole('button', { name: /删除片段 02/ }).click();
    await expect(page.locator('[data-testid="segment-card"]')).toHaveCount(1);
    await assertNoValidationErrors(page);
    await expect(page.locator('.run-state__label')).toHaveText('待运行');
    await expect(page.getByRole('button', { name: '运行流水线' })).toBeEnabled();

    // Minimum segment duration is configurable and is enforced against the current interval.
    await selectNode(page, '标记片段');
    const minInput = page.getByTestId('min-duration-input');
    const commitMin = async (value: string) => {
      const response = page.waitForResponse(
        (res) => res.request().method() === 'PATCH' && new URL(res.url()).pathname.endsWith('/settings'),
        { timeout: 8000 },
      );
      await minInput.fill(value);
      await minInput.press('Enter');
      await response;
      await page.waitForTimeout(100);
    };
    await commitMin('2.0');
    await expect(page.locator('.segment-card__error').first()).toContainText('少于最小时长 2.00 秒');
    await expect(page.getByRole('button', { name: '运行流水线' })).toBeDisabled();
    await commitMin('0.5');
    await assertNoValidationErrors(page);
    await expect(page.getByRole('button', { name: '运行流水线' })).toBeEnabled();

    // Canvas node cards are keyboard-focusable buttons; Enter selects and opens the node.
    const parseNode = page.locator('.pipeline-node').filter({ hasText: '解析与预览' });
    await parseNode.focus();
    await expect(parseNode).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.inspector__title h2')).toHaveText('解析与预览');

    // Asset removal requires confirmation and clears intervals on confirm.
    await selectNode(page, '素材导入');
    await page.locator('.asset-now').getByRole('button', { name: '移除' }).click();
    const dialog = page.locator('dialog.confirm-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('移除素材并清空当前内容');
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.locator('.timeline')).toBeVisible();
    await expect(page.locator('.pipeline-node')).toHaveCount(4);

    await page.locator('.asset-now').getByRole('button', { name: '移除' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '移除并清空' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.locator('.timeline')).toHaveCount(0);
    await expect(page.locator('.pipeline-node')).toHaveCount(4);
    await expect(page.locator('.run-state__label')).toHaveText('等待导入素材');
    await expect(page.locator('.inspector')).toContainText('拖入视频，或点击选择文件');
    await expect(page.locator('.pipeline-node.status-success')).toHaveCount(0);
  });

  test('nodes can be dragged on the canvas and auto-arrange restores the legal fixed-order layout; deleting a node visibly reconnects edges', async ({ page }) => {
    await openApp(page);
    await uploadFixture(page, fixtures.color, '布局 样片.mp4');
    await addOptionalNode(page, 'output');
    await addOptionalNode(page, 'audio');
    await expect(page.locator('.pipeline-node')).toHaveCount(6);

    const markCard = page.locator('.pipeline-node').filter({ hasText: '标记片段' });
    const before = await markCard.boundingBox();
    if (!before) throw new Error('mark node is not visible');
    await page.mouse.move(before.x + before.width / 2, before.y + 26);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 58, before.y + 26 + 34, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => {
      const box = await markCard.boundingBox();
      return box ? Math.round(box.x - before.x) : 0;
    }).toBeGreaterThan(25);
    const moved = await markCard.boundingBox();
    expect(moved).not.toBeNull();
    expect(Math.abs((moved!.y - before.y) - 34)).toBeLessThan(25);

    await page.getByRole('button', { name: '自动整理' }).click();
    await expect.poll(async () => {
      const box = await markCard.boundingBox();
      return box ? Math.hypot(box.x - before.x, box.y - before.y) : 999;
    }, { timeout: 8000 }).toBeLessThan(14);

    // Remove audio: the remaining edge must auto-connect output → export without manual wiring.
    await selectNode(page, '提取音频');
    const beforeDelete = await page.getByTestId('remove-node-audio').innerText();
    expect(beforeDelete).toContain('移除节点');
    await page.getByTestId('remove-node-audio').click();
    await expect(page.locator('.pipeline-node')).toHaveCount(5);
    await expect(page.locator('.pipeline-node__name')).toHaveText(['素材导入', '解析与预览', '标记片段', '输出规格', '导出交付']);
    await expect(page.getByTestId('add-node-audio')).toBeEnabled();
    await expect(page.getByTestId('add-node-output')).toBeDisabled();
    await expect(page.locator('.pipeline-node').filter({ hasText: '输出规格' })).toContainText('原始分辨率');
  });
});
