import { lazy, Suspense } from 'react';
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
        <Route path="restaurant" element={<RestaurantDashboard />} />
        <Route path="donations" element={<DonationsList />} />
        <Route path="donations/new" element={<NewDonation />} />
        <Route path="donations/:id" element={<Tracking />} />
        <Route path="organization" element={<OrganizationDashboard />} />
        <Route path="organization/settings" element={<OrganizationSettings />} />
        <Route path="directory" element={<Directory />} />
        <Route path="pickups" element={<Pickups />} />
        <Route path="analytics" element={<Suspense fallback={<p className="p-6 text-sm">Loading charts…</p>}><Analytics /></Suspense>} />
        <Route path="admin" element={<Admin />} />
        <Route path="simulator" element={<Simulator />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
