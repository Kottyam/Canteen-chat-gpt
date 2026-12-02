import { supabase } from '../supabase';

async function invoke(body: Record<string, unknown>) {
  if (!supabase) throw new Error('Supabase is not enabled.');
  const { data, error } = await supabase.functions.invoke('manage-canteen-login', { body });
  if (error) {
    try {
      const context = (error as any)?.context;
      if (context?.json) {
        const payload = await context.json();
        if (payload?.error) throw new Error(String(payload.error));
      }
    } catch (parsed: any) {
      if (parsed?.message && !String(parsed.message).includes('body')) throw parsed;
    }
    throw error;
  }
  if ((data as any)?.error) throw new Error(String((data as any).error));
  return data as any;
}

export async function setCanteenLoginId(canteenId: string, loginId: string, password?: string) {
  return invoke({ action: 'set_login_id', canteen_id: canteenId, login_id: loginId, password: password || undefined });
}

export async function resetCanteenLoginPassword(canteenId: string, password: string) {
  return invoke({ action: 'reset_password', canteen_id: canteenId, password });
}

export async function changeCanteenLoginPassword(currentPassword: string, newPassword: string) {
  return invoke({ action: 'change_password', current_password: currentPassword, new_password: newPassword });
}
export async function createCanteenWithLoginId(name: string, loginId: string, password: string) {
  return invoke({ action: 'create_canteen', name, login_id: loginId, password });
}

export interface DeleteCanteenCounts {
  canteen: { id: string; name: string; login_id: string | null; archived: boolean };
  counts: Record<string, number>;
  members_active: number; members_deleted: number; admins: number; auth_users_to_remove: number;
  blockers: string[]; can_delete: boolean;
}
/** Read-only counts for the Delete Canteen dialog (Super Admin only). */
export async function loadDeleteCanteenCounts(canteenId: string): Promise<DeleteCanteenCounts> {
  if (!supabase) throw new Error('Supabase is not enabled.');
  const { data, error } = await supabase.rpc('super_admin_delete_canteen_counts', { p_canteen_id: canteenId });
  if (error) throw error;
  return data as DeleteCanteenCounts;
}
/** PERMANENT. `confirmation` = the Canteen ID (or the exact canteen name when it has no ID); re-checked on the server. */
export async function deleteCanteenPermanently(canteenId: string, confirmation: string) {
  return invoke({ action: 'delete_canteen', canteen_id: canteenId, confirmation });
}

/** Super Admin: rename a canteen. Server trims and allows 1–120 characters; refuses the reserved name GoCanteen unless that is already this canteen's name. */
export async function renameCanteen(canteenId: string, name: string) {
  return invoke({ action: 'rename_canteen', canteen_id: canteenId, name });
}
