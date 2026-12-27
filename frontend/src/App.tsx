import { ToastNotifications } from './components/ToastNotifications';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { ProtectedRoute } from './components/layout/ProtectedRoute';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { DashboardPage } from './pages/DashboardPage';
import { lazy, Suspense } from 'react';
import { HealthCheckPage } from './pages/HealthCheckPage';

const CameraDetailPage = lazy(() =>
  import('./pages/CameraDetailPage').then(({ CameraDetailPage }) => ({ default: CameraDetailPage })),
);

export default function App() {
  return (
    <BrowserRouter>
      <ToastNotifications />
      <Routes>
        {/* Public Routes */}
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />

        {/* Protected Routes */}
        <Route element={<ProtectedRoute />}>
          <Route path="/" element={<DashboardPage />} />
          <Route
            path="/cameras/:id"
            element={
              <Suspense fallback={<p className="p-6" role="status">Loading camera…</p>}>
                <CameraDetailPage />
              </Suspense>
            }
          />
          <Route path="/health-check" element={<HealthCheckPage />} />
        </Route>

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
