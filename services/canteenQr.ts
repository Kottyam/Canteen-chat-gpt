import { supabase, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../supabase';

export const MEMBER_QR_ORIGIN = 'https://www.gocanteen.online';

export interface CanteenJoinLinkInfo {
  supported: boolean;
  member_login_mode: string;
  canteen_name: string;
  token: string | null;
  enabled: boolean;
  created_at?: string;
  updated_at?: string;
  rotated_at?: string;
}

export function buildMemberJoinUrl(token: string): string {
  return `${MEMBER_QR_ORIGIN}/join/${encodeURIComponent(token)}`;
}

export function extractJoinTokenFromPath(pathname: string): string | null {
  const match = String(pathname || '').match(/^\/join\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    const decoded = decodeURIComponent(match[1]).trim();
    return decoded ? decoded : null;
  } catch {
    return null;
  }
}

export async function getOrCreateCanteenJoinLink(): Promise<CanteenJoinLinkInfo> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase.rpc('get_or_create_canteen_join_link');
  if (error || !data) {
    throw new Error(error?.message || 'Unable to load Member QR code.');
  }
  return data as CanteenJoinLinkInfo;
}

export async function regenerateCanteenJoinLink(): Promise<CanteenJoinLinkInfo> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase.rpc('regenerate_canteen_join_link');
  if (error || !data) {
    throw new Error(error?.message || 'Unable to regenerate Member QR code.');
  }
  return data as CanteenJoinLinkInfo;
}

export async function setCanteenJoinLinkEnabled(enabled: boolean): Promise<CanteenJoinLinkInfo> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase.rpc('set_canteen_join_link_enabled', { p_enabled: enabled });
  if (error || !data) {
    throw new Error(error?.message || 'Unable to update QR joining status.');
  }
  return data as CanteenJoinLinkInfo;
}

async function callPublicQrJoinFunction(payload: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/qr-join-member`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_PUBLISHABLE_KEY,
    },
    body: JSON.stringify(payload),
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(data?.error || 'Unable to process your request right now. Please try again.');
  }
  return data;
}

export async function resolveJoinToken(token: string): Promise<{ canteenName: string }> {
  const data = await callPublicQrJoinFunction({ action: 'resolve', token });
  const canteenName = String(data?.canteen_name || '').trim();
  if (!canteenName) {
    throw new Error('This QR code is no longer valid. Please contact your canteen admin.');
  }
  return { canteenName };
}

export async function submitQrJoin(input: {
  token: string;
  fullName: string;
  mobileNumber: string;
}): Promise<{ ok: true }> {
  await callPublicQrJoinFunction({
    action: 'join',
    token: input.token,
    full_name: input.fullName,
    mobile_number: input.mobileNumber,
  });
  return { ok: true };
}
