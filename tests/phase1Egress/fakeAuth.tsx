// Fake auth for Phase 1 PR 2 tests.
export const authState: any = { user: { id: 'admin-1', canteenId: 'canteen-1', role: 'admin' }, loading: false };
export const useAuth = () => authState;
