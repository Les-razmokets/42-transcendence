import { createBrowserRouter } from 'react-router';
import { Layout } from './Layout';
import { LobbyPage } from './features/lobby/LobbyPage';
import { TablePage } from './features/table/TablePage';
import { LoginPage } from './features/auth/login/LoginPage';
import { RegisterPage } from './features/auth/register/RegisterPage';
import { AccountPage } from './features/account/reservations/AccountPage';
import { CompteLayout } from './features/account/CompteLayout';
import { InformationsPage } from './features/account/informations/InformationsPage';
import { ParametresPage } from './features/account/parametres/ParametresPage';
import { NotFoundPage } from './features/erreur/NotFoundPage';
import { SafeRoute } from './SafeRoute';
import { loadTable } from './features/table/loader';
import { CasinoTablesPage } from './features/admin/tables/CasinoTablesPage';
import { CasinoSingleTablePage } from './features/admin/tables/CasinoSingleTablePage';
import { CasinoMembersPage } from './features/admin/members/CasinoMembersPage';
import { StatusPage } from './features/status/StatusPage';
import { CasinoReservationsPage } from './features/admin/reservations/CasinoReservationsPage';
import { CasinoSettingsPage } from './features/admin/settings/CasinoSettingsPage';
import { AdminLayout } from './features/admin/AdminLayout';
import { CasinoLayout } from './features/admin/CasinoLayout';
import { SignupFortyTwoPage } from './features/auth/register/SignupFortyTwoPage';
import { ConfirmationPage } from './features/account/confirmation/ConfirmationPage';
import { AdminCasinosPage } from './features/admin/casinos/AdminCasinosPage';
import {
  AdminHomePage,
} from './features/admin/AdminPages';
import { AdminUsersPage } from './features/admin/users/AdminUsersPage';
import { ErreurPage } from './features/erreur/ErreurPage';
import { CasinoStatsPage } from './features/admin/stats/CasinoStatsPage';
import { LegalPage } from './features/legal/LegalPage';
import { LegalContenu } from './features/legal/LegalContenu';

//liste de toutes les routes, chaque url affiche son composant
export const router = createBrowserRouter([
  {
    path: '/',
    //page d'erreur si un composant ou un loader plante
    errorElement: <ErreurPage />,
    children: [
      // publiques
      { path: 'login', element: <LoginPage /> },
      { path: 'status', element: <StatusPage /> },
      { path: 'register', element: <RegisterPage /> },
      { path: 'signup/42', element: <SignupFortyTwoPage /> },
      { path: 'privacy', element: <LegalPage type="confidentialite" /> },
      { path: 'terms', element: <LegalPage type="conditions" /> },

      // safe
      {
        element: <SafeRoute />,
        children: [
          {
            element: <Layout />,
            children: [
              { index: true, element: <LobbyPage /> },
              {
                path: 'account',
                element: <CompteLayout />,
                children: [
                  { index: true, element: <AccountPage /> },
                  // sur téléphone : écrans de navigation (en-tête avec titre et retour, voir Layout)
                  {
                    path: 'informations',
                    element: <InformationsPage />,
                    handle: { titre: 'compte.informations.titre', details: 'entete.monCompte', retour: '/account' },
                  },
                  {
                    path: 'parametres',
                    element: <ParametresPage />,
                    handle: { titre: 'compte.parametres.titre', details: 'entete.monCompte', retour: '/account' },
                  },
                  {
                    path: 'privacy',
                    element: <LegalContenu type="confidentialite" />,
                    handle: { titre: 'legal.confidentialite.titre', details: 'entete.monCompte', retour: '/account' }
                  },
                  {
                    path: 'terms',
                    element: <LegalContenu type="conditions" />,
                    handle: { titre: 'legal.conditions.titre', details: 'entete.monCompte', retour: '/account' }
                  },
                ],
              },
              { path: 'reservations/:reservationId', element: <ConfirmationPage />},
            ],
          },
            //loadTable charge les donnees avant d'afficher la page table
            { path: 'casinos/:casinoId/tables/:tableId', element: <TablePage />, loader: loadTable, HydrateFallback: () => null},
        ],
      },

      //toutes les url inconnues
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  //partie admin protegee aussi, avec son propre layout
  {
    path: '/admin',
    errorElement: <ErreurPage />,
    element: <SafeRoute />,
    children: [
      {
        element: <AdminLayout />,
        children: [
          { index: true, element: <AdminHomePage /> },
          { path: 'users', element: <AdminUsersPage /> },
          { path: 'casinos', element: <AdminCasinosPage /> },
          {
            path: 'casinos/:casinoId',
            element: <CasinoLayout />,
            children: [
              { index: true, element: <CasinoTablesPage /> },
              { path: 'tables/:tableId', element: <CasinoSingleTablePage /> },
              { path: 'reservations', element: <CasinoReservationsPage /> },
              { path: 'members', element: <CasinoMembersPage /> },
              { path: 'stats', element: <CasinoStatsPage /> },
              { path: 'settings', element: <CasinoSettingsPage /> },
            ],
          },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);
