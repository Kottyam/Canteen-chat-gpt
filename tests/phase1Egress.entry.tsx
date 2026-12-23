// Entry for Phase 1 PR 2 tests: real DataProvider + React, fake auth and fake Supabase (no network).
export { DataProvider } from '../context/DataContext';
export { handlers, calls, unsubscribed, resetFake } from './phase1Egress/fakeSupabase';
export { act, createElement } from 'react';
export { createRoot } from 'react-dom/client';
