import { Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { ProjectRouteGuard } from './components/auth/ProjectRouteGuard';
import { useAuthz } from './context/AuthzContext';
import { HubPage } from './pages/HubPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectSpacePage } from './pages/ProjectSpacePage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProjectRouteRedirect } from './components/auth/ProjectRouteRedirect';

const App = () => {
  const { signedIn, authReady } = useAuthz();

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface px-4 text-text">
        <p className="text-sm font-semibold text-primary">Initializing secure session...</p>
      </div>
    );
  }

  if (!signedIn) {
    return (
      <Routes>
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }

  return (
    <AppShell>
      <Routes>
        <Route
          path="/"
          element={
            <ProtectedRoute capability="hub.view">
              <HubPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/projects"
          element={
            <ProtectedRoute capability="projects.view">
              <ProjectsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/projects/:projectId/overview"
          element={
            <ProtectedRoute capability="projects.view">
              <ProjectRouteGuard>
                <ProjectSpacePage activeTab="overview" />
              </ProjectRouteGuard>
            </ProtectedRoute>
          }
        />
        <Route
          path="/projects/:projectId/work/:paneId"
          element={
            <ProtectedRoute capability="projects.view">
              <ProjectRouteGuard>
                <ProjectSpacePage activeTab="work" />
              </ProjectRouteGuard>
            </ProtectedRoute>
          }
        />
        <Route
          path="/projects/:projectId/work"
          element={
            <ProtectedRoute capability="projects.view">
              <ProjectRouteGuard>
                <ProjectSpacePage activeTab="work" />
              </ProjectRouteGuard>
            </ProtectedRoute>
          }
        />
        <Route
          path="/projects/:projectId/tools"
          element={
            <ProtectedRoute capability="projects.view">
              <ProjectRouteGuard>
                <ProjectSpacePage activeTab="tools" />
              </ProjectRouteGuard>
            </ProtectedRoute>
          }
        />
        <Route path="/projects/:projectId" element={<ProjectRouteRedirect />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </AppShell>
  );
};

export default App;
