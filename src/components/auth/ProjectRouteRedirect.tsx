import { Navigate, useParams, useSearchParams } from 'react-router-dom';

export const ProjectRouteRedirect = () => {
  const { projectId = '' } = useParams();
  const [searchParams] = useSearchParams();

  if (!projectId) {
    return <Navigate to="/projects" replace />;
  }

  const query = searchParams.toString();
  const hasNoteId = Boolean(searchParams.get('noteId'));
  const targetBase = hasNoteId
    ? `/projects/${projectId}/work`
    : `/projects/${projectId}/overview`;

  return (
    <Navigate
      to={query ? `${targetBase}?${query}` : targetBase}
      replace
    />
  );
};
