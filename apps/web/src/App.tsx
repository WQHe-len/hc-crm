import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { AuthGate } from './auth/AuthGate';
import { ModulePage } from './pages/ModulePage';

export function App() {
  return (
    <BrowserRouter>
      <AuthGate>
        <Routes>
          <Route path="/" element={<ModulePage moduleKey="home" />} />
          <Route path="/customers/:tab?" element={<ModulePage moduleKey="customers" />} />
          <Route path="/conflicts/:tab?" element={<ModulePage moduleKey="conflicts" />} />
          <Route path="/assistant" element={<ModulePage moduleKey="assistant" />} />
          <Route path="/admin/:tab?" element={<ModulePage moduleKey="admin" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthGate>
    </BrowserRouter>
  );
}
