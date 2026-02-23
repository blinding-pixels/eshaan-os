import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { Cluster } from './Cluster';
import { cn } from '../../lib/cn';
import { useAuthz } from '../../context/AuthzContext';
import { appTabs } from '../../lib/policy';
import { ProfilePanel } from '../auth/ProfilePanel';

export const AppShell = ({ children }: { children: ReactNode }) => {
  const { sessionSummary, canGlobal } = useAuthz();
  const visibleTabs = appTabs.filter((tab) => canGlobal(tab.capability));

  return (
    <div className="min-h-screen bg-surface text-text">
      <a
        href="#main-content"
        className="skip-link absolute left-3 top-3 z-50 -translate-y-20 rounded-panel bg-primary px-3 py-2 text-on-primary transition-transform focus-visible:translate-y-0"
      >
        Skip to main content
      </a>

      <header className="border-b border-border-muted bg-surface-elevated">
        <div className="mx-auto max-w-7xl px-4 py-4">
          <Cluster className="justify-between" gap="sm">
            <Cluster gap="xs">
              <p className="heading-3 text-primary">Eshaan OS</p>
              <p className="text-sm text-muted">
                {sessionSummary.name} ({sessionSummary.role})
              </p>
            </Cluster>
            <Cluster gap="sm">
              <nav aria-label="Primary navigation">
                <ul className="flex flex-wrap gap-2">
                  {visibleTabs.map((tab) => (
                    <li key={tab.to}>
                      <NavLink
                        to={tab.to}
                        className={({ isActive }) =>
                          cn(
                            'inline-flex rounded-panel px-3 py-2 text-sm font-semibold text-primary',
                            isActive && 'bg-primary text-on-primary',
                          )
                        }
                      >
                        {tab.label}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </nav>
              <ProfilePanel />
            </Cluster>
          </Cluster>
        </div>
      </header>

      <main id="main-content" className="mx-auto max-w-7xl px-4 py-6">
        {children}
      </main>

      <footer className="border-t border-border-muted bg-surface-elevated">
        <div className="mx-auto max-w-7xl px-4 py-4 text-sm text-muted">
          Accessible personal control plane. Keyboard-first and token-driven.
        </div>
      </footer>
    </div>
  );
};
