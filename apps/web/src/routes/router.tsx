import { createBrowserRouter, Navigate } from 'react-router-dom';
import { AgendamentosPage } from '@/pages/AgendamentosPage';
import { AgendamentoFlowPage } from '@/pages/AgendamentoFlowPage';
import { ReagendamentoPage } from '@/pages/ReagendamentoPage';
import { ServiceCatalogPage } from '@/pages/ServiceCatalogPage';
import { ServiceDetailPage } from '@/pages/ServiceDetailPage';
import { TechnicalStatusPage } from '@/pages/TechnicalStatusPage';
import { RegisterPage } from '@/pages/RegisterPage';
import { LoginPage } from '@/pages/LoginPage';
import { ForgotPasswordPage } from '@/pages/ForgotPasswordPage';
import { ClientProfilePage } from '@/pages/ClientProfilePage';
import { NotificationsPage } from '@/pages/NotificationsPage';
import { FichaAnamnesePage } from '@/pages/FichaAnamnesePage';
import { AdminClientProfilePage } from '@/pages/AdminClientProfilePage';
import { AdminHorariosPage } from '@/pages/AdminHorariosPage';
import { AdminAgendaBloqueiosPage } from '@/pages/AdminAgendaBloqueiosPage';
import { AdminDashboardPage } from '@/pages/AdminDashboardPage';
import { AdminRoute } from './AdminRoute';
import { ProtectedRoute } from './ProtectedRoute';

export const router = createBrowserRouter([
  {
    path: '/',
    element: <Navigate to="/servicos" replace />,
  },
  {
    path: '/agendamentos',
    element: <AgendamentosPage />,
  },
  {
    path: '/agendar/:serviceId',
    element: (
      <ProtectedRoute>
        <AgendamentoFlowPage />
      </ProtectedRoute>
    ),
  },
  {
    path: '/agendar',
    element: (
      <ProtectedRoute>
        <AgendamentoFlowPage />
      </ProtectedRoute>
    ),
  },
  {
    path: '/agendamentos/reagendar/:id',
    element: (
      <ProtectedRoute>
        <ReagendamentoPage />
      </ProtectedRoute>
    ),
  },
  {
    path: '/agendamentos/reagendar',
    element: (
      <ProtectedRoute>
        <ReagendamentoPage />
      </ProtectedRoute>
    ),
  },
  {
    path: '/servicos',
    element: <ServiceCatalogPage />,
  },
  {
    path: '/servicos/:serviceId',
    element: <ServiceDetailPage />,
  },
  {
    path: '/status',
    element: <TechnicalStatusPage />,
  },
  {
    path: '/cadastro',
    element: <RegisterPage />,
  },
  {
    path: '/login',
    element: <LoginPage />,
  },
  {
    path: '/recuperar-senha',
    element: <ForgotPasswordPage />,
  },
  {
    path: '/esqueci-senha',
    element: <Navigate to="/recuperar-senha" replace />,
  },
  {
    path: '/perfil',
    element: (
      <ProtectedRoute>
        <ClientProfilePage />
      </ProtectedRoute>
    ),
  },
  {
    path: '/notificacoes',
    element: (
      <ProtectedRoute>
        <NotificationsPage />
      </ProtectedRoute>
    ),
  },
  {
    path: '/admin',
    element: (
      <ProtectedRoute>
        <AdminRoute>
          <AdminDashboardPage />
        </AdminRoute>
      </ProtectedRoute>
    ),
  },
  {
    path: '/anamnese',
    element: <FichaAnamnesePage />,
  },
  {
    path: '/admin/clientes/:clientId',
    element: (
      <ProtectedRoute>
        <AdminRoute>
          <AdminClientProfilePage />
        </AdminRoute>
      </ProtectedRoute>
    ),
  },
  {
    path: '/admin/horarios',
    element: (
      <ProtectedRoute>
        <AdminRoute>
          <AdminHorariosPage />
        </AdminRoute>
      </ProtectedRoute>
    ),
  },
  {
    path: '/admin/bloqueios',
    element: (
      <ProtectedRoute>
        <AdminRoute>
          <AdminAgendaBloqueiosPage />
        </AdminRoute>
      </ProtectedRoute>
    ),
  },
  {
    path: '/admin/:section',
    element: (
      <ProtectedRoute>
        <AdminRoute>
          <AdminDashboardPage />
        </AdminRoute>
      </ProtectedRoute>
    ),
  },
  {
    path: '/horarios',
    element: (
      <ProtectedRoute>
        <AdminRoute>
          <AdminHorariosPage />
        </AdminRoute>
      </ProtectedRoute>
    ),
  },
  {
    path: '*',
    element: <Navigate to="/servicos" replace />,
  },
]);
