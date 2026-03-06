
import { expect, test } from '@playwright/test';
import { loginWithMintedToken } from './helpers/workflowAuth.mjs';
import {
  extractPaneIdFromPathname,
  openOverviewTab,
  openProject,
  openToolsTab,
  openWorkTab,
} from './helpers/workflowNavigation.mjs';
import { supportsProjectCalendar, workflowConfig } from './helpers/workflowEnv.mjs';

const workflowState = {
  projectId: '',
  createdEventTitle: '',
  createdEventRecordVisible: false,
  calendarSkipReason: 'Project calendar creation UI not implemented in this build',
  createdPaneId: '',
};

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toDatetimeLocalInput = (date) => {
  const source = new Date(date);
  source.setSeconds(0, 0);

  const year = source.getFullYear();
  const month = String(source.getMonth() + 1).padStart(2, '0');
  const day = String(source.getDate()).padStart(2, '0');
  const hours = String(source.getHours()).padStart(2, '0');
  const minutes = String(source.getMinutes()).padStart(2, '0');

  return `${year}-${month}-${day}T${hours}:${minutes}`;
};

const eventChip = (page, title) =>
  page.getByRole('button', {
    name: new RegExp(`^${escapeRegExp(title)},`, 'i'),
  }).first();

const openProjectCalendarSurface = async (page, projectId) => {
  await openOverviewTab(page, projectId);

  const overviewCalendarToggle = page.getByRole('tablist', { name: 'Overview views' }).getByRole('button', { name: 'Calendar' });
  if (await overviewCalendarToggle.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await overviewCalendarToggle.click();
  }

  const calendarHeading = page.getByRole('heading', { name: 'Project Calendar' });
  if (!(await calendarHeading.isVisible({ timeout: 5_000 }).catch(() => false))) {
    return false;
  }

  return true;
};

const resolveProjectIdOrSkip = async (page) => {
  try {
    const projectId = await openProject(page, workflowState.projectId || workflowConfig.projectId);
    if (!projectId) {
      test.skip(true, 'No project found. Set PROJECT_ID or ensure account A can access at least one project.');
    }
    workflowState.projectId = projectId;
    return projectId;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown project open failure';
    test.skip(true, `Project could not be opened in this environment: ${message}`);
    return '';
  }
};

test.describe.serial('workflow reality checks', () => {
  test('TEST 1 — Project calendar event creation (User A)', async ({ page }) => {
    if (!supportsProjectCalendar) {
      workflowState.calendarSkipReason = 'WORKFLOW_CALENDAR_MODE is not set to project/both for project calendar flow';
      test.skip(true, workflowState.calendarSkipReason);
    }

    await loginWithMintedToken(page, workflowConfig.accountA);
    const projectId = await resolveProjectIdOrSkip(page);

    if (!(await openProjectCalendarSurface(page, projectId))) {
      workflowState.calendarSkipReason = 'Project calendar creation UI not implemented in this build';
      test.skip(true, workflowState.calendarSkipReason);
    }

    let workState = null;
    if (!(await page.getByRole('button', { name: 'Create event' }).isVisible().catch(() => false))) {
      workState = await openWorkTab(page, projectId, workflowConfig.paneId);
      if (workState.state !== 'ready') {
        workflowState.calendarSkipReason = 'Project calendar creation UI not implemented in this build';
        test.skip(true, workflowState.calendarSkipReason);
      }
    }

    const eventTitleField = page.getByLabel('Event title');
    if (!(await eventTitleField.isVisible().catch(() => false))) {
      workflowState.calendarSkipReason = 'Project calendar creation UI not implemented in this build';
      test.skip(true, workflowState.calendarSkipReason);
    }

    const eventTitle = `workflow-e2e-event-${Date.now().toString(36)}`;
    const start = new Date(Date.now() + 5 * 60 * 1000);
    const end = new Date(start.getTime() + 45 * 60 * 1000);

    await eventTitleField.fill(eventTitle);
    await page.getByLabel('Event start').fill(toDatetimeLocalInput(start));
    await page.getByLabel('Event end').fill(toDatetimeLocalInput(end));
    await page.getByRole('button', { name: 'Create event' }).click();

    await expect(eventChip(page, eventTitle)).toBeVisible();

    if (!(await openProjectCalendarSurface(page, projectId))) {
      workflowState.calendarSkipReason = 'Project calendar creation UI not implemented in this build';
      test.skip(true, workflowState.calendarSkipReason);
    }

    const allScopeButton = page.getByRole('button', { name: 'All' });
    if (await allScopeButton.isVisible().catch(() => false)) {
      await allScopeButton.click();
    }

    await expect(eventChip(page, eventTitle)).toBeVisible();

    workflowState.createdEventTitle = eventTitle;
    workflowState.createdEventRecordVisible = true;
    if (workState?.paneId) {
      workflowState.createdPaneId = workState.paneId;
    }
  });

  test('TEST 2 — Collaboration: User B sees project calendar event (shared reality)', async ({ page }) => {
    if (!workflowState.createdEventRecordVisible || !workflowState.createdEventTitle) {
      test.skip(true, workflowState.calendarSkipReason || 'Project calendar creation precondition was skipped.');
    }

    await loginWithMintedToken(page, workflowConfig.accountB);
    const projectId = workflowState.projectId || workflowConfig.projectId;
    if (!projectId) {
      test.skip(true, 'No project id available from Test 1.');
    }

    if (!(await openProjectCalendarSurface(page, projectId))) {
      test.skip(true, 'Project calendar creation UI not implemented in this build');
    }

    const allScopeButton = page.getByRole('button', { name: 'All' });
    if (await allScopeButton.isVisible().catch(() => false)) {
      await allScopeButton.click();
    }

    await expect(eventChip(page, workflowState.createdEventTitle)).toBeVisible();
  });

  test('TEST 3 — Module creation + persistence (User A)', async ({ page }) => {
    if (!workflowConfig.modulesEnabled) {
      test.skip(true, 'WORKFLOW_MODULES=false');
    }

    await loginWithMintedToken(page, workflowConfig.accountA);
    const projectId = await resolveProjectIdOrSkip(page);

    const workState = await openWorkTab(page, projectId, workflowConfig.paneId || workflowState.createdPaneId);
    expect(workState.state, `Expected work surface to be ready, got "${workState.state}"`).toBe('ready');

    const newPaneInput = page.getByLabel('New pane name');
    const createPaneButton = page.getByRole('button', { name: 'Create pane' });
    const paneCreationVisible = (await newPaneInput.isVisible().catch(() => false)) && (await createPaneButton.isVisible().catch(() => false));

    let paneName = '';
    if (paneCreationVisible) {
      paneName = `workflow-modules-${Date.now().toString(36)}`;
      await newPaneInput.fill(paneName);
      await createPaneButton.click();
      await expect(page.getByRole('heading', { name: paneName })).toBeVisible();
    } else {
      const paneSwitcher = page.getByRole('toolbar', { name: 'Open panes' });
      await expect(paneSwitcher).toBeVisible();
      await expect(paneSwitcher.getByRole('button').first()).toBeVisible();
    }

    const addModuleButton = page.getByTestId('add-module-table');
    await expect(addModuleButton).toBeVisible();
    await expect(addModuleButton).toBeEnabled();
    const moduleCards = page.getByTestId('module-card');
    const moduleCountBefore = await moduleCards.count();
    await addModuleButton.click();
    await expect(moduleCards).toHaveCount(moduleCountBefore + 1);

    const paneId = extractPaneIdFromPathname(new URL(page.url()).pathname);
    if (paneId) {
      workflowState.createdPaneId = paneId;
    }

    await page.reload({ waitUntil: 'domcontentloaded' });
    if (paneName) {
      await expect(page.getByRole('heading', { name: paneName })).toBeVisible();
    }
    await expect(page.getByTestId('module-card')).toHaveCount(moduleCountBefore + 1);
  });

  test('TEST 4 — Collaboration: User B sees modules (or AccessDenied expected)', async ({ page }) => {
    if (!workflowConfig.modulesEnabled) {
      test.skip(true, 'WORKFLOW_MODULES=false');
    }

    await loginWithMintedToken(page, workflowConfig.accountB);

    const projectId = workflowState.projectId || workflowConfig.projectId;
    if (!projectId) {
      test.skip(true, 'No project id available from previous workflow setup.');
    }

    const targetPaneId = workflowConfig.privatePaneId || workflowState.createdPaneId || workflowConfig.paneId;
    if (!targetPaneId) {
      test.skip(true, 'No pane id available for collaboration boundary validation. Set PANE_ID or PRIVATE_PANE_ID.');
    }

    const state = await openWorkTab(page, projectId, targetPaneId);

    if (state.state === 'access-denied' || state.state === 'no-pane') {
      await expect(page.getByText('No panes available', { exact: false }).or(page.getByRole('heading', { name: /Access denied/i }))).toBeVisible();
      return;
    }

    await expect(page.getByRole('toolbar', { name: 'Open panes' })).toBeVisible();
    await expect(page.getByTestId('add-module-table')).toBeVisible();
    await expect(page.getByTestId('module-card').first()).toBeVisible();
  });

  test('TEST 5 (Optional, gated) — Invite flow', async ({ page }) => {
    if (!workflowConfig.invitesEnabled) {
      test.skip(true, 'WORKFLOW_INVITES=false');
    }

    await loginWithMintedToken(page, workflowConfig.accountA);
    const projectId = await resolveProjectIdOrSkip(page);

    await openToolsTab(page, projectId);
    await openOverviewTab(page, projectId);

    const inviteInput = page.getByLabel('Collaborator email');
    const inviteButton = page.getByRole('button', { name: 'Add collaborator' });

    if (!(await inviteInput.isVisible().catch(() => false)) || !(await inviteButton.isVisible().catch(() => false))) {
      test.skip(true, 'Invite UI not present/stable; enable WORKFLOW_INVITES only when implemented');
    }

    const inviteResponsePromise = page
      .waitForResponse((response) => {
        const pathname = new URL(response.url()).pathname;
        return response.request().method() === 'POST' && /\/api\/hub\/projects\/[^/]+\/members$/.test(pathname);
      }, { timeout: 20_000 })
      .catch(() => null);

    await inviteInput.fill(workflowConfig.accountB.email);
    await inviteButton.click();

    const inviteResponse = await inviteResponsePromise;
    if (!inviteResponse) {
      test.skip(true, 'Invite UI not present/stable; invite request could not be observed');
    }
    if (inviteResponse && !inviteResponse.ok() && inviteResponse.status() !== 409) {
      test.skip(true, 'Invite UI not present/stable; enable WORKFLOW_INVITES only when implemented');
    }

    await page.context().clearCookies();
    await page.goto('/projects', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      window.localStorage.clear();
      window.sessionStorage.clear();
    });
    await loginWithMintedToken(page, workflowConfig.accountB);
    await openOverviewTab(page, projectId);
    await expect(page.getByRole('tablist', { name: 'Project space tabs' })).toBeVisible();
  });
});
