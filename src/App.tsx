import { Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { ProjectRouteGuard } from './components/auth/ProjectRouteGuard';
import { useAuthz } from './context/AuthzContext';
import { HubPage } from './pages/HubPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectPage } from './pages/ProjectPage';
import { LessonsPage } from './pages/LessonsPage';
import { MediaPage } from './pages/MediaPage';
import { DevPage } from './pages/DevPage';
import { BlockingInputsPage } from './pages/BlockingInputsPage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';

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
          path="/projects/:projectId"
          element={
            <ProtectedRoute capability="projects.view">
              <ProjectRouteGuard>
                <ProjectPage />
              </ProjectRouteGuard>
            </ProtectedRoute>
          }
        />
        <Route
          path="/lessons"
          element={
            <ProtectedRoute capability="lessons.view">
              <LessonsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/media"
          element={
            <ProtectedRoute capability="media.view">
              <MediaPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dev"
          element={
            <ProtectedRoute capability="dev.view">
              <DevPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/blocked-inputs"
          element={
            <ProtectedRoute capability="blockedInputs.view">
              <BlockingInputsPage />
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </AppShell>
  );
};

export default App;
