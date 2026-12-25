import { lazy, Suspense, type ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/Layout';
import { useSession } from './context/Session';
import Landing from './pages/Landing';
import Register from './pages/Register';
import AdminSignIn from './pages/AdminSignIn';
import SignIn from './pages/SignIn';
import RestaurantDashboard from './pages/RestaurantDashboard';
import NewDonation from './pages/NewDonation';
import DonationsList from './pages/DonationsList';
import Tracking from './pages/Tracking';
import OrganizationDashboard from './pages/OrganizationDashboard';
import OrganizationSettings from './pages/OrganizationSettings';
import Directory from './pages/Directory';
import Pickups from './pages/Pickups';
const Analytics = lazy(() => import('./pages/Analytics'));
import Admin from './pages/Admin';
import Simulator from './pages/Simulator';
const Collect = lazy(() => import('./pages/Collect'));

/** Sends a signed-in user away from pages that belong to another role. */
function Only({ roles, devOk, children }: { roles: Array<'admin' | 'restaurant' | 'organization'>; devOk?: boolean; children: ReactElement }) {
  const { user, ready, demoMode, signedIn } = useSession();
  if (!ready || !user) return children; // the app shell handles loading and signing in
  if (roles.includes(user.role as never) || (devOk && demoMode && !signedIn)) return children;
  return <Navigate to={user.role === 'restaurant' ? '/app/restaurant' : user.role === 'organization' ? '/app/organization' : '/app/admin'} replace />;
}
function AppIndex() {
  const { user, ready } = useSession();
  // Wait for the demo user list; redirecting earlier sends every role to the admin page.
  if (!ready) return <p className="p-6 text-sm" role="status">Loading…</p>;
  return <Navigate to={user?.role === 'restaurant' ? '/app/restaurant' : user?.role === 'organization' ? '/app/organization' : '/app/admin'} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/register" element={<Register />} />
      <Route path="/sign-in" element={<SignIn />} />
      <Route path="/admin/sign-in" element={<AdminSignIn />} />
      {/* Collector pickup page: authorised only by the pickup link token, no demo user. */}
      <Route path="/collect" element={<Suspense fallback={<p className="p-6 text-sm">Loading pickup…</p>}><Collect /></Suspense>} />
      <Route path="/app" element={<AppShell />}>
        <Route index element={<AppIndex />} />
        <Route path="restaurant" element={<Only roles={['restaurant', 'admin']}><RestaurantDashboard /></Only>} />
        <Route path="donations" element={<Only roles={['restaurant', 'admin']}><DonationsList /></Only>} />
        <Route path="donations/new" element={<Only roles={['restaurant', 'admin']}><NewDonation /></Only>} />
        <Route path="donations/:id" element={<Tracking />} />
        <Route path="organization" element={<Only roles={['organization', 'admin']}><OrganizationDashboard /></Only>} />
        <Route path="organization/settings" element={<Only roles={['organization', 'admin']}><OrganizationSettings /></Only>} />
        <Route path="directory" element={<Only roles={['admin']} devOk><Directory /></Only>} />
        <Route path="pickups" element={<Pickups />} />
        <Route path="analytics" element={<Only roles={['restaurant', 'admin']}><Suspense fallback={<p className="p-6 text-sm">Loading charts…</p>}><Analytics /></Suspense></Only>} />
        <Route path="admin" element={<Only roles={['admin']}><Admin /></Only>} />
        <Route path="simulator" element={<Only roles={['admin']} devOk><Simulator /></Only>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
