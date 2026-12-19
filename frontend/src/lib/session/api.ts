import type { MeResponse, MyProfileWithMemberships } from '@transcendence/shared';
import { request } from '@/lib/api';

// Who is logged in, or null. GET /auth/session always answers 200 ({ user } or
// { user: null }), never 401: the browser logs every 4xx in red in the console.
// In its own file (not in lib/api.ts) so the tests' vi.mock('@/lib/api') also
// replaces the `request` it calls.
export async function recupererSession(): Promise<MyProfileWithMemberships | null> {
    const { user } = await request<MeResponse>('GET', '/auth/session');
    return user;
}
