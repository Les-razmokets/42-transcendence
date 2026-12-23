import { useSession } from '../../lib/session/contexte';

// utilisateur connecte (null si personne)
export function useCurrentUser() {
  return useSession().user;
}
