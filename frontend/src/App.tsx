import { RouterProvider } from 'react-router/dom';
import { router } from './Routes';
import { SessionProvider } from './lib/session/SessionProvider';

//session autour du router pour que toutes les pages sachent qui est connecte
export default function App() {
  return (
    <SessionProvider>
      <RouterProvider router={router} />
    </SessionProvider>
  )
}
