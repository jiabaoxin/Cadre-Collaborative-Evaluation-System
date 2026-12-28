import { test, expect } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

async function login(page: import('@playwright/test').Page, phone: string, password: string) {
  await page.goto('/login');
  await page.getByTestId('phone-input').fill(phone);
  await page.getByTestId('password-input').fill(password);
  await page.getByTestId('password-login-submit').click();
  await expect(page.getByTestId('password-login-submit')).toHaveCount(0);
}

async function logout(page: import('@playwright/test').Page) {
  await page.getByTestId('logout-button').click();
  await expect(page.getByTestId('phone-input')).toBeVisible();
}

test('登录页仅保留密码登录与视觉检查', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: '欢迎登录' })).toBeVisible();
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(page.getByText('验证码登录')).toHaveCount(0);
  await expect(page.getByText('获取验证码')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/login-desktop.png', fullPage: true });
  await page.getByTestId('phone-input').fill('18531243057');
  await page.getByTestId('password-input').fill('Tr@123456');
  await page.getByTestId('password-login-submit').click();
  await expect(page.locator('.worksheet-row')).toHaveCount(32);
  await logout(page);
});

test('互评、五维图、管理进度、导出与结果发布完整流程', async ({ page }) => {
  const request = page.request;
  // 王峰评价技术中心（梁三龙所在部门），验证真实名单账号和整表下拉填写流程。
  await login(page, '18729292658', 'Tr@123456');
  await expect(page.locator('.worksheet-row')).toHaveCount(32);
  await page.screenshot({ path: 'test-results/person-home-desktop.png', fullPage: true });
  const target = page.locator('.worksheet-row').filter({ hasText: '梁三龙' });
  await expect(target).toHaveCount(1);
  const targetSelects = target.locator('select[data-testid^="score-select-"]');
  await expect(targetSelects).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) await targetSelects.nth(index).selectOption('excellent');
  await expect(page.getByTestId('worksheet-save-state')).toContainText('草稿已自动保存');
  await page.screenshot({ path: 'test-results/person-form-desktop.png', fullPage: true });
  await page.getByTestId('submit-all').click();
  await expect(page.getByRole('dialog')).toContainText('说明还需 10 字');
  await page.getByRole('dialog').getByRole('button', { name: '返回检查' }).click();
  const comments = target.locator('textarea[data-testid^="score-comment-"]');
  await expect(comments).toHaveCount(5);
  await comments.first().fill('一二三四五六七八九');
  for (let index = 1; index < 5; index += 1) await comments.nth(index).fill('协同反馈及时，交付成果完整，具体事实依据充分。');
  await expect(page.getByTestId('worksheet-save-state')).toContainText('草稿已自动保存');
  await page.getByTestId('submit-all').click();
  await expect(page.getByRole('dialog')).toContainText('说明还需 1 字');
  await page.getByRole('dialog').getByRole('button', { name: '返回检查' }).click();
  await comments.first().fill('协同反馈及时，交付成果完整，具体事实依据充分。');
  await expect(page.getByTestId('worksheet-save-state')).toContainText('草稿已自动保存');
  await page.reload();
  await expect(page.getByTestId('reason-input')).toHaveCount(0);
  const reloadedTarget = page.locator('.worksheet-row').filter({ hasText: '梁三龙' });
  await expect(reloadedTarget.locator('textarea[data-testid^="score-comment-"]').first()).toHaveValue('协同反馈及时，交付成果完整，具体事实依据充分。');
  await expect(page.getByTestId('five-dimension-radar')).toHaveCount(0);

  await page.getByTestId('submit-all').click();
  await page.getByTestId('confirm-worksheet-submit').click();
  await expect(page.locator('.worksheet-row').filter({ hasText: '梁三龙' })).toContainText('已提交');
  await expect(page.getByText('评价已提交，感谢您的反馈')).toBeVisible();
  await expect(page.getByTestId('five-dimension-radar')).toHaveCount(0);
  await logout(page);

  // 管理员检查单页进度和15/20人分页，并直接验证导出文件。
  await login(page, '13800000000', 'Admin@123456');
  // 管理员访问评价人首页（如关掉浏览器后重新打开根地址）应回到管理后台，而不是渲染评价人页面。
  await page.goto('/');
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: '评价工作台' })).toBeVisible();
  await page.goto('/my-results');
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/admin/progress');
  await expect(page.getByTestId('progress-page')).toBeVisible();
  await page.getByRole('tab', { name: '按互评组查看' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(20);
  const salesGroup = page.getByRole('row').filter({ hasText: '陈浩东' });
  await expect(salesGroup).toHaveCount(1);
  await expect(salesGroup).toContainText('销售二部');
  await expect(salesGroup).toContainText('张旭');
  await expect(salesGroup).toContainText('31');
  const hrGroup = page.getByRole('row').filter({ hasText: '张楠' });
  await expect(hrGroup).toContainText('人力资源部');
  await expect(hrGroup).toContainText('孙玉冰');
  await page.screenshot({ path: 'test-results/admin-groups-desktop.png', fullPage: true });
  await page.getByRole('tab', { name: '按人员查看' }).click();
  await expect(page.getByTestId('person-row')).toHaveCount(20);
  await page.getByTestId('page-size').selectOption('15');
  await expect(page.getByTestId('person-row')).toHaveCount(15);
  const wang = page.getByTestId('person-row').filter({ hasText: '王峰' });
  await expect(wang).toHaveCount(1);
  await wang.click();
  await expect(page.getByRole('dialog')).toContainText('32');
  await page.getByRole('button', { name: '关闭抽屉' }).click();

  const currentResponse = await request.get('/api/periods/current');
  expect(currentResponse.ok()).toBeTruthy();
  const { period } = await currentResponse.json();
  const exportResponse = await request.get(`/api/admin/results/export?periodId=${period.id}`);
  expect(exportResponse.ok()).toBeTruthy();
  expect(exportResponse.headers()['content-type']).toContain('spreadsheet');
  const workbook = await exportResponse.body();
  expect(workbook.length).toBeGreaterThan(1000);
  expect(workbook.subarray(0, 2).toString()).toBe('PK');

  // 关闭并发布后，梁三龙只能查看自己所属技术中心的匿名平均结果。
  const closeResponse = await request.post(`/api/admin/periods/${period.id}/close`);
  expect(closeResponse.ok()).toBeTruthy();
  const publishResponse = await request.post(`/api/admin/periods/${period.id}/publish-result`, { data: { publish: true } });
  expect(publishResponse.ok()).toBeTruthy();
  await logout(page);

  await login(page, '18531243057', 'Tr@123456');
  await page.getByRole('link', { name: '我的结果' }).click();
  await expect(page.getByTestId('my-average-total')).toContainText('15');
  await expect(page.getByTestId('my-department-radar')).toBeVisible();
  await expect(page.getByText('有效评价').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/my-results-desktop.png', fullPage: true });

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByTestId('my-department-radar')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBeFalsy();
  await page.screenshot({ path: 'test-results/my-results-mobile.png', fullPage: true });
});

test('评价项库与新建周期六项表单配置', async ({ page }) => {
  await login(page, '13800000000', 'Admin@123456');
  await page.goto('/admin/evaluation-config');
  await expect(page.getByTestId('add-item')).toBeVisible();
  await page.getByTestId('add-item').click();
  await page.getByTestId('item-title-input').fill('执行结果质量是否稳定');
  await page.locator('#library-item-form input').nth(1).fill('执行质量');
  await page.getByRole('checkbox', { name: '在新建周期中默认启用此评价项' }).uncheck();
  await page.getByTestId('save-item').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.goto('/admin/periods');
  await expect(page.getByRole('heading', { name: '周期管理', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: '评价项库' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '评分配置' })).toHaveCount(0);
  await page.getByTestId('new-period-button').click();
  await expect(page.getByTestId('period-items-editor')).toBeVisible();
  await expect(page.locator('textarea[id^="comment-"]')).toHaveCount(0);
  await page.getByTestId('add-period-custom-item').click();
  await expect(page.getByTestId('period-items-editor')).toContainText('已选 6 / 10 项');
  await page.getByLabel('周期名称', { exact: true }).fill('2030年第4季度');
  await page.getByLabel('年度', { exact: true }).fill('2030');
  await page.getByLabel('季度', { exact: true }).selectOption('4');
  await page.getByLabel('开始时间', { exact: true }).fill('2030年10月1日 00:00:00');
  await page.getByLabel('结束时间', { exact: true }).fill('2030年12月31日 23:59:00');
  await expect(page.getByLabel('开始时间', { exact: true })).toHaveValue('2030年10月1日 00:00:00');
  await expect(page.getByLabel('结束时间', { exact: true })).toHaveValue('2030年12月31日 23:59:00');
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/admin/periods') && response.request().method() === 'POST'),
    page.getByTestId('create-period-submit').click(),
  ]);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const periodRow = page.getByRole('row').filter({ hasText: '2030年第4季度' });
  await expect(periodRow).toHaveCount(1);
  await periodRow.getByTestId('draft-edit-items').click();
  await expect(page.getByTestId('period-items-editor')).toContainText('已选 6 / 10 项');
  await page.screenshot({ path: 'test-results/admin-period-items.png', fullPage: true });
  await page.getByLabel('周期名称', { exact: true }).fill('2030年第4季度（干部协同）');
  await page.getByLabel('开始时间', { exact: true }).fill('2030年10月2日 00:00:00');
  await page.getByRole('button', { name: '保存基本信息与表单' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: '2030年第4季度（干部协同）' })).toHaveCount(1);

  const periodsResponse = await page.request.get('/api/admin/periods');
  const periods = await periodsResponse.json();
  const period = periods.items.find((item: { name: string }) => item.name === '2030年第4季度（干部协同）');
  expect(new Date(period.startAt).getDate()).toBe(2);
  const itemsResponse = await page.request.get(`/api/admin/periods/${period.id}/items`);
  const snapshot = await itemsResponse.json();
  expect(snapshot.items).toHaveLength(6);
  expect(snapshot.items.some((item: { code: string }) => item.code.startsWith('custom_'))).toBeTruthy();
});

test('多开放周期切换、历史表单只读与历史结果切换', async ({ page }) => {
  await login(page, '13800000000', 'Admin@123456');
  const periodsResponse = await page.request.get('/api/admin/periods');
  const periods = await periodsResponse.json();
  const q1 = periods.items.find((item: { year: number; quarter: number }) => item.year === 2027 && item.quarter === 1);
  const custom = periods.items.find((item: { name: string }) => item.name === '2030年第4季度（干部协同）');
  const historical = periods.items.find((item: { year: number; quarter: number }) => item.year === 2026 && item.quarter === 4);
  expect((await page.request.post(`/api/admin/periods/${q1.id}/open`)).ok()).toBeTruthy();
  expect((await page.request.post(`/api/admin/periods/${custom.id}/open`)).ok()).toBeTruthy();
  await logout(page);

  await login(page, '18729292658', 'Tr@123456');
  await expect(page.getByTestId('period-switcher')).toHaveValue(String(q1.id));
  await page.getByTestId('period-switcher').selectOption(String(custom.id));
  await expect(page.locator('.worksheet-row')).toHaveCount(32);
  const customTarget = page.locator('.worksheet-row').filter({ hasText: '梁三龙' });
  await expect(customTarget.locator('select[data-testid^="score-select-"]')).toHaveCount(6);
  await expect(page.getByTestId('reason-input')).toHaveCount(0);
  await expect(page.getByTestId('five-dimension-radar')).toHaveCount(0);

  await page.goto(`/?periodId=${historical.id}`);
  await expect(page.getByTestId('period-switcher')).toHaveValue(String(historical.id));
  await expect(page.getByText('本周期已关闭', { exact: false }).first()).toBeVisible();
  await expect(page.locator('.worksheet-row')).toHaveCount(32);
  await expect(page.getByTestId('save-worksheet')).toHaveCount(0);
  await expect(page.getByTestId('submit-all')).toHaveCount(0);
  await expect(page.locator('.worksheet-select').first()).toBeDisabled();

  await logout(page);
  await login(page, '18531243057', 'Tr@123456');
  await page.getByRole('link', { name: '我的结果' }).click();
  await expect(page.getByTestId('result-period-switcher')).toHaveValue(String(historical.id));
  await expect(page.getByTestId('my-average-total')).toContainText('15');
  await page.getByTestId('result-period-switcher').selectOption(String(custom.id));
  await expect(page.getByText('本周期仍在进行中')).toBeVisible();
  await page.screenshot({ path: 'test-results/period-history-switch.png', fullPage: true });
});

test('管理员按人员查看结果及雷达图评分矩阵', async ({ page }) => {
  await login(page, '13800000000', 'Admin@123456');
  await page.goto('/admin/results');
  await page.getByLabel('选择评价周期', { exact: true }).selectOption('1');
  const liang = page.getByTestId('person-result-row').filter({ hasText: '梁三龙' });
  await expect(liang).toHaveCount(1);
  await expect(liang.locator('td').first()).toHaveText('梁三龙');
  await expect(liang.locator('td').nth(1)).toHaveText('1');
  await liang.click();
  await expect(page.getByTestId('person-result-modal')).toBeVisible();
  await expect(page.getByTestId('five-dimension-radar')).toBeVisible();
  const matrix = page.locator('.score-matrix-table');
  await expect(matrix).toContainText('评价人\\评价项');
  await expect(matrix.locator('tbody tr')).toHaveCount(1);
  await expect(matrix).toContainText('王峰');
  await page.screenshot({ path: 'test-results/admin-person-result-modal.png', fullPage: true });
});
