import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { fixturePaths } from '../helpers/fixtures.js';
import type { ProjectView } from '../../shared/types.js';
import {
  addSegmentAt,
  assertNoValidationErrors,
  captureProjectCreation,
  commitSegmentTime,
  configureSegment,
  openApp,
  uploadFixture,
  waitForFinished,
} from './helpers.js';

const fixtures = fixturePaths();

test.describe('失败隔离、部分完成 ZIP、只重试失败片段与过期结果', () => {
  test('one test-double failure yields 2 successful artifacts, retries only the failed task, then editing turns the round stale and a new round replaces it', async ({ page, request }, testInfo) => {
    const created = captureProjectCreation(page);
    await openApp(page);
    const project = (await (await created).json()) as ProjectView;

    await uploadFixture(page, fixtures.long, '重试 演示.mp4');
    await addSegmentAt(page, 0.4);
    await configureSegment(page, 1, { name: '片段甲', start: 0.4, end: 2.2 });
    await addSegmentAt(page, 2.6);
    await configureSegment(page, 2, { name: '片段乙', start: 2.6, end: 4.4 });
    await addSegmentAt(page, 4.8);
    await configureSegment(page, 3, { name: '片段丙', start: 4.8, end: 6.6 });
    await assertNoValidationErrors(page);
    await expect(page.locator('[data-testid="segment-card"]')).toHaveCount(3);

    // Ask the dedicated E2E harness to fail the first attempt of task order 2, once.
    const injected = await request.post('/__test/fail-next', { data: { order: 2, times: 1 } });
    expect(injected.ok()).toBe(true);

    await page.getByRole('button', { name: '运行流水线' }).click();
    await waitForFinished(page, 'partial_failure');

    await expect(page.locator('.run-state__label')).toHaveText('部分失败');
    await expect(page.locator('.delivery-summary')).toContainText('部分完成');
    await expect(page.locator('.delivery-summary')).toContainText('2 个片段成功、1 个失败');
    await expect(page.locator('[data-testid="task-group"]')).toHaveCount(3);
    await expect(page.locator('[data-testid="task-group"][data-task-status="success"]')).toHaveCount(2);
    await expect(page.locator('[data-testid="task-group"][data-task-status="failed"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="artifact-row"]')).toHaveCount(2);
    await expect(page.locator('[data-testid="artifact-row"]')).toHaveCount(2);

    const failedGroup = page.locator('[data-testid="task-group"][data-task-status="failed"]');
    await expect(failedGroup).toContainText('片段乙');
    await expect(failedGroup).toContainText('测试替身注入：模拟编码器临时故障');
    await expect(failedGroup.locator('.task-failure__copy strong')).toContainText('编码视频');
    await expect(failedGroup.locator('[data-testid="retry-task"]')).toBeEnabled();
    await expect(page.locator('.pipeline-node').filter({ hasText: '导出交付' })).toContainText('部分完成');
    await expect(page.locator('.flow-edge--active')).toHaveCount(0);

    // The ZIP is real and contains ONLY the two successful artifacts, with an explicit partial marker.
    await expect(page.getByTestId('zip-download')).toContainText('下载成功产物（部分完成）');
    const [partialZip] = await Promise.all([page.waitForEvent('download'), page.getByTestId('zip-download').click()]);
    expect(partialZip.suggestedFilename()).toBe('重试 演示_交付_部分完成.zip');
    const partialZipPath = testInfo.outputPath('partial.zip');
    fs.mkdirSync(path.dirname(partialZipPath), { recursive: true });
    await partialZip.saveAs(partialZipPath);
    const partialEntries = unzipSync(new Uint8Array(fs.readFileSync(partialZipPath)));
    expect(Object.keys(partialEntries).sort()).toEqual([
      '重试 演示_01_片段甲_video.mp4',
      '重试 演示_03_片段丙_video.mp4',
    ]);

    const harnessAfterPartial = await (await request.get(`/__test/project/${project.id}`)).json();
    expect(harnessAfterPartial.executionLog.map((entry: { order: number }) => entry.order)).toEqual([1, 2, 3]);
    expect(harnessAfterPartial.executionLog.every((entry: { attempt: number }) => entry.attempt === 1)).toBe(true);

    const partialSnapshot = (await (await request.get(`/api/projects/${project.id}`)).json()) as ProjectView;
    const beforeRetry = partialSnapshot.currentRun!;
    expect(beforeRetry.tasks.map((task) => task.status)).toEqual(['success', 'failed', 'success']);
    expect(beforeRetry.tasks[1].artifacts).toHaveLength(0);
    const stableArtifactIds = [beforeRetry.tasks[0].artifacts[0].id, beforeRetry.tasks[2].artifacts[0].id];

    // Retry only the failed task. Existing successes and their artifact IDs must remain untouched.
    await failedGroup.locator('[data-testid="retry-task"]').click();
    await waitForFinished(page, 'success');

    const harnessAfterRetry = await (await request.get(`/__test/project/${project.id}`)).json();
    expect(harnessAfterRetry.executionLog.map((entry: { order: number; attempt: number }) => `${entry.order}:${entry.attempt}`)).toEqual([
      '1:1',
      '2:1',
      '3:1',
      '2:2',
    ]);
    expect(harnessAfterRetry.run.tasks.map((task: { attempts: number }) => task.attempts)).toEqual([1, 2, 1]);

    const retriedSnapshot = (await (await request.get(`/api/projects/${project.id}`)).json()) as ProjectView;
    expect(retriedSnapshot.currentRun?.status).toBe('success');
    expect(retriedSnapshot.currentRun?.tasks.map((task) => task.status)).toEqual(['success', 'success', 'success']);
    expect(retriedSnapshot.currentRun?.tasks[0].artifacts[0].id).toBe(stableArtifactIds[0]);
    expect(retriedSnapshot.currentRun?.tasks[2].artifacts[0].id).toBe(stableArtifactIds[1]);
    expect(retriedSnapshot.currentRun?.tasks[1].artifacts).toHaveLength(1);

    await expect(page.locator('.delivery-summary')).toContainText('全部完成');
    await expect(page.locator('[data-testid="task-group"][data-task-status="success"]')).toHaveCount(3);
    await expect(page.locator('[data-testid="artifact-row"]')).toHaveCount(3);
    await expect(page.getByTestId('zip-download')).toContainText('下载全部成功产物');
    await expect(page.locator('.partial-tag')).toHaveCount(0);
    const [completeZip] = await Promise.all([page.waitForEvent('download'), page.getByTestId('zip-download').click()]);
    expect(completeZip.suggestedFilename()).toBe('重试 演示_交付_全部完成.zip');

    // Editing an interval immediately marks the finished delivery stale; the main export hides it.
    await page.getByRole('tab', { name: /标记与时间轴/ }).click();
    await commitSegmentTime(page, 3, '出点', 6.2);
    await expect(page.locator('.run-state__label')).toHaveText('结果已过期');
    await expect(page.locator('.run-state')).toHaveClass(/run-state--stale/);
    await page.getByTestId('tab-delivery').click();
    await expect(page.locator('.delivery--stale')).toBeVisible();
    await expect(page.locator('.stale-banner')).toContainText('上次结果已过期');
    await expect(page.locator('.delivery--stale [data-testid="artifact-row"]')).toHaveCount(0);
    await expect(page.getByTestId('zip-download')).toHaveCount(0);

    await page.getByTestId('toggle-stale-results').click();
    const staleResults = page.locator('#stale-results-panel');
    await expect(staleResults).toBeVisible();
    await expect(staleResults.locator('.stale-results__head')).toContainText('上次结果（已过期）');
    await expect(staleResults.locator('[data-testid="artifact-row"]')).toHaveCount(3);
    await expect(staleResults.locator('[data-testid="retry-task"]')).toHaveCount(0);

    // A new round follows the current config and replaces the previous one everywhere.
    await page.getByRole('button', { name: '运行流水线' }).click();
    await waitForFinished(page, 'success');
    await expect(page.locator('.delivery-round')).toHaveText('ROUND 02');
    await expect(page.locator('.delivery-summary')).toContainText('全部完成');
    await expect(page.locator('[data-testid="task-group"]')).toHaveCount(3);
    await expect(page.locator('[data-testid="artifact-row"]')).toHaveCount(3);
    await expect(page.locator('.stale-banner')).toHaveCount(0);
    await expect(page.locator('#stale-results-panel')).toHaveCount(0);
    await expect(page.locator('[data-testid="artifact-row"]').first()).toContainText('重试 演示_01_片段甲_video.mp4');

    const newSnapshot = (await (await request.get(`/api/projects/${project.id}`)).json()) as ProjectView;
    expect(newSnapshot.currentRun?.id).not.toBe(beforeRetry.id);
    expect(newSnapshot.currentRun?.tasks[2].end).toBe(6.2);
    const oldIds = new Set(beforeRetry.tasks.flatMap((task) => task.artifacts.map((artifact) => artifact.id)));
    const newIds = newSnapshot.currentRun!.tasks.flatMap((task) => task.artifacts.map((artifact) => artifact.id));
    expect(newIds.some((id) => oldIds.has(id))).toBe(false);
    const oldDownload = await request.get(beforeRetry.tasks[0].artifacts[0].downloadUrl);
    expect(oldDownload.status()).toBe(404);
    const oldZip = await request.get(`/api/projects/${project.id}/runs/${beforeRetry.id}/zip`);
    expect(oldZip.status()).toBe(404);
  });
});
