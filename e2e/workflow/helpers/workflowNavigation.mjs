
import { expect } from '@playwright/test';

export const extractProjectIdFromHref = (href) => {
  const match = String(href || '').match(/\/projects\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : '';
};

export const extractProjectIdFromPathname = (pathname) => {
  const match = String(pathname || '').match(/\/projects\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : '';
};

export const extractPaneIdFromPathname = (pathname) => {
  const match = String(pathname || '').match(/\/projects\/[^/]+\/work\/([^/?]+)/);
  return match ? decodeURIComponent(match[1]) : '';
};

export const openProjectsIndex = async (page) => {
  await page.goto('/projects', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Projects' }).first()).toBeVisible();
};

export const openProject = async (page, preferredProjectId = '') => {
  await openProjectsIndex(page);

  if (preferredProjectId) {
    await page.goto(`/projects/${encodeURIComponent(preferredProjectId)}/overview`, { waitUntil: 'domcontentloaded' });
    await waitForProjectRoute(page);
    return extractProjectIdFromPathname(new URL(page.url()).pathname) || preferredProjectId;
  }

  const projectList = page.getByRole('list', { name: 'Project list' });
  await expect(projectList).toBeVisible();

  const projectItems = projectList.getByRole('listitem');
  const count = await projectItems.count();
  if (count === 0) {
    return '';
  }

  const firstOverviewLink = projectItems.first().getByRole('link', { name: 'Overview' });
  const href = await firstOverviewLink.getAttribute('href');
  const projectId = extractProjectIdFromHref(href);
  await firstOverviewLink.click();

  await waitForProjectRoute(page);
  return extractProjectIdFromPathname(new URL(page.url()).pathname) || projectId;
};

export const openOverviewTab = async (page, projectId) => {
  await page.goto(`/projects/${encodeURIComponent(projectId)}/overview`, { waitUntil: 'domcontentloaded' });
  await waitForProjectRoute(page);
};

const detectWorkBoundary = async (page) => {
  const accessDeniedHeading = page.getByRole('heading', { name: /Access denied/i });
  if (await accessDeniedHeading.isVisible().catch(() => false)) {
    return { kind: 'access-denied', paneId: '' };
  }

  const noPaneNotice = page.getByText('No panes available', { exact: false });
  if (await noPaneNotice.isVisible().catch(() => false)) {
    return { kind: 'no-pane', paneId: '' };
  }

  const workPanesHeading = page.getByRole('heading', { name: 'Work Panes' });
  if (await workPanesHeading.isVisible().catch(() => false)) {
    return {
      kind: 'ready',
      paneId: extractPaneIdFromPathname(new URL(page.url()).pathname),
    };
  }

  return { kind: 'unknown', paneId: '' };
};

export const openWorkTab = async (page, projectId, preferredPaneId = '') => {
  const openAndReadState = async (target) => {
    await page.goto(target, { waitUntil: 'domcontentloaded' });

    await Promise.race([
      page.getByRole('heading', { name: 'Work Panes' }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => null),
      page.getByRole('heading', { name: /Access denied/i }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => null),
      page.getByText('No panes available', { exact: false }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => null),
    ]);

    return detectWorkBoundary(page);
  };

  if (preferredPaneId) {
    const preferredState = await openAndReadState(`/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(preferredPaneId)}`);
    if (preferredState.kind === 'ready') {
      return {
        paneId: preferredState.paneId || preferredPaneId,
        state: preferredState.kind,
      };
    }
  }

  const fallbackState = await openAndReadState(`/projects/${encodeURIComponent(projectId)}/work`);
  return {
    paneId: fallbackState.paneId,
    state: fallbackState.kind,
  };
};

export const openToolsTab = async (page, projectId) => {
  await page.goto(`/projects/${encodeURIComponent(projectId)}/tools`, { waitUntil: 'domcontentloaded' });
  await waitForProjectRoute(page);
};

const waitForProjectRoute = async (page) => {
  await page.waitForURL((url) => /\/projects\/[^/]+\/(overview|work|tools)(?:\/|$)/.test(url.pathname), {
    timeout: 15_000,
  });
};
