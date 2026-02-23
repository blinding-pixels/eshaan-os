import { useEffect, useState } from 'react';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { useActivity } from '../context/ActivityContext';
import { listPullRequests } from '../services/githubService';
import type { PullRequestItem } from '../types/domain';

export const DevWorkPanel = () => {
  const { addEvent } = useActivity();
  const [prs, setPrs] = useState<PullRequestItem[]>([]);
  const [status, setStatus] = useState('Loading pull requests...');
  const [researchLink, setResearchLink] = useState('https://developer.mozilla.org/en-US/docs/Web/Accessibility');
  const [links, setLinks] = useState<string[]>([]);

  useEffect(() => {
    void (async () => {
      const result = await listPullRequests();
      if (result.blockedReason || result.error || !result.data) {
        setStatus(result.blockedReason || result.error || 'Unable to load pull requests');
        return;
      }
      setPrs(result.data);
      setStatus('Pull requests loaded');
    })();
  }, []);

  const addResearchLink = () => {
    if (!researchLink.trim()) {
      return;
    }

    setLinks((existing) => [researchLink.trim(), ...existing]);
    addEvent({ category: 'dev', message: `Saved research link ${researchLink.trim()}` });
    setResearchLink('');
  };

  return (
    <Panel
      title="Dev Work + GitHub"
      description="Phase 10: mood board, research store, read-only PR list, and deep-link to GitHub actions."
    >
      <p className="mb-3 text-sm text-muted" aria-live="polite">
        {status}
      </p>

      <div className="mb-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <section className="rounded-panel border border-border-muted bg-surface p-3">
          <h3 className="heading-4 text-primary">Project Mood Board</h3>
          <ul className="mt-2 flex flex-wrap gap-2 text-sm text-primary">
            <li className="rounded-panel bg-info-subtle px-2 py-1">Accessible by default</li>
            <li className="rounded-panel bg-info-subtle px-2 py-1">Deterministic layout</li>
            <li className="rounded-panel bg-info-subtle px-2 py-1">Automation first</li>
          </ul>
        </section>

        <section className="rounded-panel border border-border-muted bg-surface p-3">
          <h3 className="heading-4 text-primary">Research Link Store</h3>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="sr-only" htmlFor="research-link">
              Research link
            </label>
            <input
              id="research-link"
              value={researchLink}
              onChange={(event) => setResearchLink(event.target.value)}
              className="min-w-72 flex-1 rounded-panel border border-border-muted bg-surface px-3 py-2"
            />
            <button
              type="button"
              onClick={addResearchLink}
              className="rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
            >
              Save Link
            </button>
          </div>
          <ul className="mt-2 space-y-1">
            {links.map((link) => (
              <li key={link}>
                <a href={link} target="_blank" rel="noreferrer" className="text-sm text-primary underline">
                  {link}
                </a>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <DataTable
        caption="Pull requests"
        columns={[
          { id: 'title', header: 'Title', render: (pr: PullRequestItem) => pr.title },
          { id: 'repo', header: 'Repository', render: (pr: PullRequestItem) => pr.repository },
          { id: 'author', header: 'Author', render: (pr: PullRequestItem) => pr.author },
          { id: 'status', header: 'State', render: (pr: PullRequestItem) => pr.status },
          {
            id: 'open',
            header: 'Open',
            render: (pr: PullRequestItem) => (
              <a
                href={pr.url}
                target="_blank"
                rel="noreferrer"
                className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
              >
                View PR
              </a>
            ),
          },
        ]}
        rows={prs}
        rowKey={(pr) => pr.id}
      />

      <a
        href="https://github.com/eshaansood/eshaan-os/actions"
        target="_blank"
        rel="noreferrer"
        className="mt-4 inline-flex rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
      >
        Open GitHub Actions
      </a>
    </Panel>
  );
};
