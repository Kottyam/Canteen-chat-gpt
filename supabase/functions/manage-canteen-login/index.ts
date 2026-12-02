import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

const LOGIN_EMAIL_DOMAIN = 'canteen.gocanteen.online'
const PLACEHOLDER_OWNER_EMAIL_DOMAIN = 'placeholder.gocanteen.online'
const ADMIN_PERMISSIONS = [
  'dashboard', 'members', 'orders', 'guest_orders', 'menu', 'daily_reports',
  'monthly_reports', 'revenue', 'expenses', 'bills', 'payments', 'time_management', 'holidays',
] as const

const normalizeLoginId = (value: string) => String(value || '').trim().toUpperCase()
const isValidLoginId = (id: string) => /^[A-Z0-9]{3,16}$/.test(id) && /[A-Z]/.test(id)
const loginEmail = (id: string) => `${id.toLowerCase()}@${LOGIN_EMAIL_DOMAIN}`
const validPassword = (v: string) => typeof v === 'string' && v.length >= 8 && v.length <= 128
const employeeCodeFor = (authId: string) => `CANTEENLOGIN-${authId.replaceAll('-', '')}`

const safeAuthError = (error: any, fallback: string) => {
  const message = String(error?.message || '').trim()
  if (!message) return fallback
  if (/duplicate|already.*use|already.*registered|email.*exists/i.test(message)) {
    return 'This Canteen ID is already in use.'
  }
  if (/password/i.test(message)) return 'Could not update the Canteen ID password. Please try again.'
  return fallback
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)

  const url = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || ''
  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } })

  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token) return json({ error: 'Authentication required.' }, 401)
  const { data: { user: caller }, error: callerError } = await admin.auth.getUser(token)
  if (callerError || !caller) return json({ error: 'Authentication required.' }, 401)

  const { data: callerProfile, error: callerProfileError } = await admin.from('profiles')
    .select('id,role,admin_role,status,canteen_id')
    .eq('id', caller.id)
    .maybeSingle()
  if (callerProfileError) return json({ error: callerProfileError.message }, 500)
  if (!callerProfile || callerProfile.role !== 'admin' || callerProfile.status !== 'active') {
    return json({ error: 'You are not authorized to manage Canteen ID login.' }, 403)
  }

  const isSuperAdmin = callerProfile.admin_role === 'super_admin'
  let body: any
  try { body = await req.json() } catch { return json({ error: 'Invalid request.' }, 400) }
  const action = String(body?.action || '')

  const requireSuperAdmin = () => {
    if (!isSuperAdmin) return json({ error: 'Super Admin authorization required.' }, 403)
    return null
  }

  const loadCanteen = async (canteenId: string) => {
    const { data, error } = await admin.from('canteens')
      .select('id,name,login_id,login_user_id,archived')
      .eq('id', canteenId)
      .maybeSingle()
    if (error) throw error
    if (!data) return { error: json({ error: 'Canteen not found.' }, 404) }
    return { canteen: data as any }
  }

  if (action === 'set_login_id') {
    const denied = requireSuperAdmin(); if (denied) return denied
    const canteenId = String(body?.canteen_id || '').trim()
    const loginId = normalizeLoginId(body?.login_id)
    const password = String(body?.password || '')
    if (!canteenId) return json({ error: 'Canteen is required.' }, 400)
    if (!isValidLoginId(loginId)) {
      return json({ error: 'Canteen ID must be 3–16 letters or numbers, include a letter, and is not case-sensitive.' }, 400)
    }
    try {
      const loaded = await loadCanteen(canteenId)
      if (loaded.error) return loaded.error
      const canteen = loaded.canteen

      const { data: taken, error: takenError } = await admin.from('canteens')
        .select('id')
        .ilike('login_id', loginId)
        .neq('id', canteenId)
        .maybeSingle()
      if (takenError) return json({ error: takenError.message }, 500)
      if (taken) return json({ error: 'This Canteen ID is already in use.' }, 409)

      if (!canteen.login_user_id) {
        if (!validPassword(password)) return json({ error: 'Initial password must be at least 8 characters.' }, 400)
        const email = loginEmail(loginId)
        const { data: created, error: createError } = await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          app_metadata: { role: 'admin', canteen_login: true },
          user_metadata: { login_id: loginId, canteen_id: canteenId, full_name: 'Canteen admin', account_type: 'canteen_login' },
        })
        if (createError || !created.user) {
          return json({ error: safeAuthError(createError, 'Could not create the Canteen ID login.') }, 400)
        }
        const authId = created.user.id
        const { error: profileError } = await admin.from('profiles').insert({
          id: authId,
          employee_code: employeeCodeFor(authId),
          sr_number: null,
          full_name: 'Canteen admin',
          mobile_number: null,
          role: 'admin',
          admin_role: 'staff_admin',
          status: 'active',
          is_first_login: false,
          canteen_id: canteenId,
          onboarding_completed: true,
        })
        if (profileError) {
          await admin.auth.admin.deleteUser(authId)
          return json({ error: profileError.message }, 500)
        }
        const { error: permError } = await admin.from('admin_permissions').insert(
          ADMIN_PERMISSIONS.map((permission) => ({
            admin_id: authId,
            canteen_id: canteenId,
            permission,
            enabled: true,
            created_by: caller.id,
          })),
        )
        if (permError) {
          await admin.from('admin_permissions').delete().eq('admin_id', authId).eq('canteen_id', canteenId)
          await admin.from('profiles').delete().eq('id', authId)
          await admin.auth.admin.deleteUser(authId)
          return json({ error: permError.message }, 500)
        }
        const { error: updateError } = await admin.from('canteens')
          .update({ login_id: loginId, login_user_id: authId, updated_at: new Date().toISOString() })
          .eq('id', canteenId)
        if (updateError) {
          await admin.from('admin_permissions').delete().eq('admin_id', authId).eq('canteen_id', canteenId)
          await admin.from('profiles').delete().eq('id', authId)
          await admin.auth.admin.deleteUser(authId)
          return json({ error: updateError.message }, 500)
        }
        return json({ ok: true, login_id: loginId, created: true })
      }

      if (canteen.login_id !== loginId) {
        const { error: emailError } = await admin.auth.admin.updateUserById(canteen.login_user_id, {
          email: loginEmail(loginId),
          email_confirm: true,
          app_metadata: { role: 'admin', canteen_login: true },
          user_metadata: { login_id: loginId, canteen_id: canteenId, full_name: 'Canteen admin', account_type: 'canteen_login' },
        })
        if (emailError) return json({ error: safeAuthError(emailError, 'Could not update the Canteen ID.') }, 400)
        const { error: updateError } = await admin.from('canteens')
          .update({ login_id: loginId, updated_at: new Date().toISOString() })
          .eq('id', canteenId)
        if (updateError) {
          if (canteen.login_id) {
            await admin.auth.admin.updateUserById(canteen.login_user_id, {
              email: loginEmail(canteen.login_id),
              email_confirm: true,
            })
          }
          return json({ error: updateError.message }, 500)
        }
      }
      return json({ ok: true, login_id: loginId, created: false })
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Could not save the Canteen ID.' }, 500)
    }
  }

  if (action === 'reset_password') {
    const denied = requireSuperAdmin(); if (denied) return denied
    const canteenId = String(body?.canteen_id || '').trim()
    const password = String(body?.password || '')
    if (!canteenId) return json({ error: 'Canteen is required.' }, 400)
    if (!validPassword(password)) return json({ error: 'Password must be at least 8 characters.' }, 400)
    try {
      const loaded = await loadCanteen(canteenId)
      if (loaded.error) return loaded.error
      if (!loaded.canteen.login_user_id) return json({ error: 'Set a Canteen ID before resetting the password.' }, 400)
      const { error } = await admin.auth.admin.updateUserById(loaded.canteen.login_user_id, { password })
      if (error) return json({ error: safeAuthError(error, 'Could not reset the Canteen ID password.') }, 400)
      return json({ ok: true })
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Could not reset the password.' }, 500)
    }
  }

  if (action === 'change_password') {
    const { data: owned } = await admin.from('canteens')
      .select('id,login_id,login_user_id')
      .eq('login_user_id', caller.id)
      .maybeSingle()
    const isCanteenLogin = Boolean(
      owned?.login_user_id === caller.id
      || caller.app_metadata?.canteen_login === true
      || String(caller.email || '').toLowerCase().endsWith(`@${LOGIN_EMAIL_DOMAIN}`),
    )
    if (!isCanteenLogin || !owned) {
      return json({ error: 'Only the Canteen ID login can change this password.' }, 403)
    }
    const currentPassword = String(body?.current_password || '')
    const newPassword = String(body?.new_password || '')
    if (!currentPassword) return json({ error: 'Enter the current password.' }, 400)
    if (!validPassword(newPassword)) return json({ error: 'New password must be at least 8 characters.' }, 400)
    if (currentPassword === newPassword) return json({ error: 'New password must be different from the current password.' }, 400)
    if (!anonKey) return json({ error: 'Could not verify the current password.' }, 500)
    const verifier = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
    const { data: verified, error: verifyError } = await verifier.auth.signInWithPassword({
      email: String(caller.email || loginEmail(owned.login_id || '')),
      password: currentPassword,
    })
    if (verifyError || verified.user?.id !== caller.id) {
      try { await verifier.auth.signOut() } catch { /* ignore */ }
      return json({ error: 'Incorrect current password.' }, 400)
    }
    try { await verifier.auth.signOut() } catch { /* ignore */ }
    const { error: updateError } = await admin.auth.admin.updateUserById(caller.id, { password: newPassword })
    if (updateError) return json({ error: safeAuthError(updateError, 'Could not update the password.') }, 400)
    return json({ ok: true })
  }

  if (action === 'create_canteen') {
    // ID-only canteen (no Google account): Super Admin creates the canteen with a Canteen ID.
    // owner_id is a dedicated placeholder auth user that can never sign in; the canteen admin
    // signs in with the Canteen ID login user (same shape as set_login_id above).
    const denied = requireSuperAdmin(); if (denied) return denied
    const name = String(body?.name || '').trim()
    const loginId = normalizeLoginId(body?.login_id)
    const password = String(body?.password || '')
    if (name.length < 1 || name.length > 120) return json({ error: 'Canteen name must be between 1 and 120 characters.' }, 400)
    if (!isValidLoginId(loginId)) {
      return json({ error: 'Canteen ID must be 3–16 letters or numbers, include a letter, and is not case-sensitive.' }, 400)
    }
    if (!validPassword(password)) return json({ error: 'Initial password must be at least 8 characters.' }, 400)

    const { data: taken, error: takenError } = await admin.from('canteens').select('id').ilike('login_id', loginId).maybeSingle()
    if (takenError) return json({ error: takenError.message }, 500)
    if (taken) return json({ error: 'This Canteen ID is already in use.' }, 409)

    let placeholderId = ''
    let loginUserId = ''
    let canteenId = ''
    const rollback = async () => {
      try {
        if (canteenId) {
          await admin.from('admin_permissions').delete().eq('canteen_id', canteenId)
          if (loginUserId) await admin.from('profiles').delete().eq('id', loginUserId)
          await admin.from('notifications').delete().eq('canteen_id', canteenId)
          await admin.from('canteens').delete().eq('id', canteenId)
        }
        if (loginUserId) await admin.auth.admin.deleteUser(loginUserId)
        if (placeholderId) await admin.auth.admin.deleteUser(placeholderId)
      } catch { /* best effort */ }
    }

    try {
      const placeholderPassword = `${crypto.randomUUID()}${crypto.randomUUID()}`
      const { data: owner, error: ownerError } = await admin.auth.admin.createUser({
        email: `canteen-owner-${crypto.randomUUID()}@${PLACEHOLDER_OWNER_EMAIL_DOMAIN}`,
        password: placeholderPassword,
        email_confirm: true,
        ban_duration: '876000h',
        app_metadata: { canteen_placeholder_owner: true },
        user_metadata: { account_type: 'canteen_placeholder_owner', login_id: loginId },
      })
      if (ownerError || !owner.user) return json({ error: 'Could not create the canteen. Please try again.' }, 500)
      placeholderId = owner.user.id

      const { data: canteenRow, error: canteenError } = await admin.from('canteens')
        .insert({ name, owner_id: placeholderId, member_login_mode: 'mobile' })
        .select('id')
        .single()
      if (canteenError || !canteenRow) { await rollback(); return json({ error: canteenError?.message || 'Could not create the canteen.' }, 500) }
      canteenId = canteenRow.id

      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email: loginEmail(loginId),
        password,
        email_confirm: true,
        app_metadata: { role: 'admin', canteen_login: true },
        user_metadata: { login_id: loginId, canteen_id: canteenId, full_name: 'Canteen admin', account_type: 'canteen_login' },
      })
      if (createError || !created.user) {
        await rollback()
        return json({ error: safeAuthError(createError, 'Could not create the Canteen ID login.') }, 400)
      }
      loginUserId = created.user.id

      const { error: profileError } = await admin.from('profiles').insert({
        id: loginUserId,
        employee_code: employeeCodeFor(loginUserId),
        sr_number: null,
        full_name: 'Canteen admin',
        mobile_number: null,
        role: 'admin',
        admin_role: 'staff_admin',
        status: 'active',
        is_first_login: false,
        canteen_id: canteenId,
        onboarding_completed: true,
      })
      if (profileError) { await rollback(); return json({ error: profileError.message }, 500) }

      const { error: permError } = await admin.from('admin_permissions').insert(
        ADMIN_PERMISSIONS.map((permission) => ({
          admin_id: loginUserId,
          canteen_id: canteenId,
          permission,
          enabled: true,
          created_by: caller.id,
        })),
      )
      if (permError) { await rollback(); return json({ error: permError.message }, 500) }

      const { error: updateError } = await admin.from('canteens')
        .update({ login_id: loginId, login_user_id: loginUserId, updated_at: new Date().toISOString() })
        .eq('id', canteenId)
      if (updateError) { await rollback(); return json({ error: updateError.message }, 500) }

      return json({ ok: true, canteen_id: canteenId, name, login_id: loginId })
    } catch (error) {
      await rollback()
      return json({ error: error instanceof Error ? error.message : 'Could not create the canteen.' }, 500)
    }
  }

  if (action === 'delete_canteen') {
    // PERMANENT delete of one ARCHIVED canteen (Super Admin only). The database function removes every row;
    // this action removes the auth users it returns (members, staff logins, the Canteen-ID login, the placeholder owner).
    // A real (Google) owner account is never returned, so it is never deleted.
    const denied = requireSuperAdmin(); if (denied) return denied
    const canteenId = String(body?.canteen_id || '').trim()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(canteenId)) return json({ error: 'Invalid canteen.' }, 400)
    const loaded = await loadCanteen(canteenId)
    if ('error' in loaded) return loaded.error
    const target = loaded.canteen
    if (callerProfile.canteen_id === canteenId) return json({ error: 'You cannot delete your own canteen.' }, 403)
    if (!target.archived) return json({ error: 'Archive this canteen first. Only an archived canteen can be deleted.' }, 409)
    // Typed confirmation, re-checked here: the Canteen ID when the canteen has one (not case-sensitive), otherwise the exact name.
    const typed = String(body?.confirmation ?? '').trim()
    const confirmed = target.login_id ? normalizeLoginId(typed) === normalizeLoginId(target.login_id) : typed === String(target.name)
    if (!typed || !confirmed) return json({ error: target.login_id ? 'The Canteen ID you typed does not match.' : 'The canteen name you typed does not match.' }, 400)

    const { data: result, error: deleteError } = await admin.rpc('super_admin_delete_canteen_data', { p_canteen_id: canteenId, p_actor_id: caller.id })
    if (deleteError) return json({ error: deleteError.message || 'Could not delete the canteen.' }, 400)

    const authIds: string[] = Array.isArray((result as any)?.auth_user_ids) ? (result as any).auth_user_ids : []
    let authDeleted = 0
    const authFailed: string[] = []
    for (const id of authIds) {
      if (id === caller.id) continue
      const { error: authError } = await admin.auth.admin.deleteUser(id)
      if (authError && !/not.?found/i.test(String(authError.message || ''))) authFailed.push(id)
      else authDeleted++
    }
    return json({ ok: true, canteen_id: canteenId, canteen_name: (result as any)?.canteen_name, counts: (result as any)?.counts || {}, auth_users_deleted: authDeleted, auth_users_failed: authFailed })
  }

  if (action === 'rename_canteen') {
    // Super Admin only: change only canteens.name (+ updated_at). No other columns.
    // The exact name "GoCanteen" is reserved for the platform canteen (super_admin_set_subscription still special-cases it).
    const denied = requireSuperAdmin(); if (denied) return denied
    const canteenId = String(body?.canteen_id || '').trim()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(canteenId)) return json({ error: 'Invalid canteen.' }, 400)
    const loaded = await loadCanteen(canteenId)
    if ('error' in loaded) return loaded.error
    const name = String(body?.name || '').trim()
    if (name.length < 1 || name.length > 120) return json({ error: 'Canteen name must be between 1 and 120 characters.' }, 400)
    if (name === 'GoCanteen' && String(loaded.canteen.name) !== 'GoCanteen') {
      return json({ error: 'That name is reserved for the platform canteen.' }, 400)
    }
    if (name === String(loaded.canteen.name)) return json({ ok: true, canteen_id: canteenId, name })
    const { error: updateError } = await admin.from('canteens')
      .update({ name, updated_at: new Date().toISOString() })
      .eq('id', canteenId)
    if (updateError) return json({ error: updateError.message || 'Could not rename the canteen.' }, 500)
    return json({ ok: true, canteen_id: canteenId, name })
  }

  return json({ error: 'Unsupported action.' }, 400)
})
