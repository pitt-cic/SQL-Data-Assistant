import { type ReactNode, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { getIdToken } from './config/cognito';
import { AuthProvider } from './hooks/useAuth';
import AssistantPage from './pages/AssistantPage';
import ForceChangePasswordPage from './pages/ForceChangePasswordPage';
import LoginPage from './pages/LoginPage';
import LogoutPage from './pages/LogoutPage';

function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/" element={<RequireAuth><AssistantPage /></RequireAuth>} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/logout" element={<LogoutPage />} />
        <Route path="/change-password" element={<ForceChangePasswordPage />} />
      </Routes>
    </AuthProvider>
  );
}

/** Render children only with a valid Cognito session (the API rejects calls without one); otherwise go to /login. */
function RequireAuth({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'checking' | 'ok' | 'none'>('checking');

  useEffect(() => {
    getIdToken().then(() => setState('ok'), () => setState('none'));
  }, []);

  if (state === 'none') return <Navigate to="/login" replace />;
  return state === 'ok' ? <>{children}</> : null;
}

export default App;
