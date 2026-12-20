import '@/pages/knowledge-workspace/shared/brand.css';
import { Navigate } from 'react-router';
import { buildRouter, Routes, type LazyRouteConfig } from './routes-base';

export { Routes };

const routeConfigOptions: LazyRouteConfig[] = [
  {
    path: '/login',
    Component: () => import('@/pages/knowledge-workspace/auth/login'),
  },
  {
    path: '/login-next',
    element: <Navigate to="/login" replace />,
  },
  {
    path: Routes.KnowledgeWorkspace,
    Component: () => import('@/pages/knowledge-workspace'),
  },
  {
    path: '*',
    element: <Navigate to={Routes.KnowledgeWorkspace} replace />,
  },
];

export const routers = buildRouter(routeConfigOptions);
