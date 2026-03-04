export const ToolsView = () => {
  const liveTools = [
    { id: 'live-1', name: 'Provider Health Check', status: 'Ready' },
    { id: 'live-2', name: 'Sync Trigger', status: 'Idle' },
    { id: 'live-3', name: 'Notification Test', status: 'Ready' },
  ];

  return (
    <section id="project-panel-tools" role="tabpanel" aria-labelledby="project-tab-tools" className="space-y-4">
      <section className="rounded-panel border border-subtle bg-elevated p-4" aria-label="Live tools section">
        <h2 className="heading-2 text-primary">Live Tools</h2>
        <p className="mt-1 text-sm text-muted">Immediate provider-backed operations with deterministic invocation patterns.</p>

        <ul className="mt-3 space-y-2">
          {liveTools.map((tool) => (
            <li
              key={tool.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-panel border border-subtle bg-surface px-3 py-2"
            >
              <div>
                <p className="text-sm font-semibold text-primary">{tool.name}</p>
                <p className="text-xs text-muted">Status: {tool.status}</p>
              </div>
              <button
                type="button"
                className="rounded-panel border border-subtle bg-surface px-3 py-2 text-xs font-semibold text-primary"
              >
                Run
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-panel border border-subtle bg-elevated p-4" aria-label="Automation builder section">
        <h2 className="heading-2 text-primary">Automation Builder</h2>
        <p className="mt-1 text-sm text-muted">Automation scaffolding placeholder using project header client references for targeting logic.</p>

        <div className="mt-3 rounded-panel border border-subtle bg-surface p-4">
          <p className="text-sm text-text">Automation Builder Shell</p>
          <ul className="mt-2 space-y-1 text-xs text-muted">
            <li>Trigger selector placeholder</li>
            <li>Condition builder placeholder</li>
            <li>Action targets placeholder (clients/collaborators)</li>
          </ul>
          <button type="button" className="mt-3 rounded-panel border border-subtle bg-surface px-3 py-2 text-xs font-semibold text-primary">
            Create Draft Automation
          </button>
        </div>
      </section>
    </section>
  );
};
