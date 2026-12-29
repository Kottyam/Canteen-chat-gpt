import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// @ts-ignore -- Deno JSR import
import { createClient } from "jsr:@supabase/supabase-js@2";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Response | Promise<Response>): void;
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MAX_BODY_BYTES = 4096;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

const INVALID_QR_MESSAGE = "This QR code is no longer valid. Please contact your canteen admin.";
const SR_UNSUPPORTED_MESSAGE = "QR joining is not available for this canteen. Please contact your canteen admin.";
const SAME_CANTEEN_DUPLICATE_MESSAGE = "This mobile number is already registered as a Member in this Canteen. Please log in with your mobile number.";
const GENERIC_DUPLICATE_MESSAGE = "This mobile number is already registered and cannot be used here. Please contact your canteen admin.";
const DELETED_OR_BLOCKED_MESSAGE = "This mobile number cannot be registered using the QR code. Please contact your canteen admin.";
const RATE_LIMIT_MESSAGE = "Too many attempts. Please wait a few minutes and try again.";

const RATE_LIMITS = {
  resolveIp10m: { windowSeconds: 600, maxHits: 1200 },
  joinIp10m: { windowSeconds: 600, maxHits: 300 },
  joinIpDay: { windowSeconds: 86400, maxHits: 1200 },
  joinToken10m: { windowSeconds: 600, maxHits: 1000 },
  joinTokenDay: { windowSeconds: 86400, maxHits: 2000 },
} as const;

const json = (body: unknown, status = 200, extraHeaders?: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...(extraHeaders || {}) },
  });

const normalizeMobile = (value: string): string => {
  const digits = String(value || "").trim().replace(/[^0-9]/g, "");
  return /^91[6-9][0-9]{9}$/.test(digits) ? digits.slice(-10) : digits;
};

const validMobile = (value: string): boolean => /^[6-9][0-9]{9}$/.test(value);

const validateName = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 100) return null;
  if (CONTROL_CHAR_PATTERN.test(trimmed)) return null;
  return trimmed;
};

const extractClientIp = (req: Request): string => {
  const cf = req.headers.get("cf-connecting-ip");
  if (cf && cf.trim()) return cf.trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff && xff.trim()) return xff.split(",")[0].trim();
  const realIp = req.headers.get("x-real-ip");
  if (realIp && realIp.trim()) return realIp.trim();
  return "unknown";
};

const sha256Hex = async (input: string): Promise<string> => {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

const checkRateLimit = async (
  admin: any,
  bucketKey: string,
  windowSeconds: number,
  maxHits: number,
): Promise<{ ok: boolean; status?: number; error?: string; retryAfter?: number }> => {
  const { data, error } = await admin.rpc("consume_canteen_join_rate_limit", {
    p_bucket_key: bucketKey,
    p_window_seconds: windowSeconds,
    p_max_hits: maxHits,
  });
  if (error || !data || typeof data.allowed !== "boolean") {
    return {
      ok: false,
      status: 503,
      error: "Service is temporarily unavailable. Please try again shortly.",
    };
  }
  if (!data.allowed) {
    return {
      ok: false,
      status: 429,
      error: RATE_LIMIT_MESSAGE,
      retryAfter: typeof data.retry_after_seconds === "number" ? data.retry_after_seconds : 60,
    };
  }
  return { ok: true };
};

const duplicateMessageForExisting = (existing: { canteen_id: string | null; role: string | null; status: string | null }, canteenId: string): string => {
  if (existing.status === "active") {
    if (existing.canteen_id === canteenId && existing.role === "employee") {
      return SAME_CANTEEN_DUPLICATE_MESSAGE;
    }
    return GENERIC_DUPLICATE_MESSAGE;
  }
  return DELETED_OR_BLOCKED_MESSAGE;
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }
  try {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    const contentLengthHeader = req.headers.get("content-length");
    if (contentLengthHeader) {
      const len = Number(contentLengthHeader);
      if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
        return json({ error: "Request body is too large." }, 413);
      }
    }

    const rawText = await req.text();
    if (new TextEncoder().encode(rawText).byteLength > MAX_BODY_BYTES) {
      return json({ error: "Request body is too large." }, 413);
    }

    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawText || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return json({ error: "Invalid request payload." }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return json({ error: "Invalid JSON payload." }, 400);
    }

    const action = String(body.action || "").trim();
    if (action !== "resolve" && action !== "info" && action !== "join") {
      return json({ error: "Invalid action." }, 400);
    }

    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (!TOKEN_PATTERN.test(token)) {
      return json({ error: INVALID_QR_MESSAGE }, 404);
    }

    const url = Deno.env.get("SUPABASE_URL")!;
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const admin = createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const ipHash = await sha256Hex(extractClientIp(req));

    if (action === "resolve" || action === "info") {
      const limitCheck = await checkRateLimit(
        admin,
        `resolve:ip:${ipHash}`,
        RATE_LIMITS.resolveIp10m.windowSeconds,
        RATE_LIMITS.resolveIp10m.maxHits,
      );
      if (!limitCheck.ok) {
        return json(
          { error: limitCheck.error },
          limitCheck.status,
          limitCheck.retryAfter ? { "Retry-After": String(limitCheck.retryAfter) } : undefined,
        );
      }
    } else {
      const tokenHash = await sha256Hex(token);
      const checks: Array<[string, number, number]> = [
        [`join:ip10m:${ipHash}`, RATE_LIMITS.joinIp10m.windowSeconds, RATE_LIMITS.joinIp10m.maxHits],
        [`join:ipday:${ipHash}`, RATE_LIMITS.joinIpDay.windowSeconds, RATE_LIMITS.joinIpDay.maxHits],
        [`join:tok10m:${tokenHash}`, RATE_LIMITS.joinToken10m.windowSeconds, RATE_LIMITS.joinToken10m.maxHits],
        [`join:tokday:${tokenHash}`, RATE_LIMITS.joinTokenDay.windowSeconds, RATE_LIMITS.joinTokenDay.maxHits],
      ];
      for (const [bucket, win, max] of checks) {
        const res = await checkRateLimit(admin, bucket, win, max);
        if (!res.ok) {
          return json(
            { error: res.error },
            res.status,
            res.retryAfter ? { "Retry-After": String(res.retryAfter) } : undefined,
          );
        }
      }
    }

    const { data: resolved, error: resolveError } = await admin.rpc("resolve_canteen_join_token", {
      p_token: token,
    });
    if (resolveError || !resolved) {
      return json({ error: "Unable to verify QR code right now. Please try again." }, 500);
    }

    if (!resolved.found || !resolved.enabled || resolved.archived || !resolved.subscription_allowed) {
      return json({ error: INVALID_QR_MESSAGE }, 404);
    }

    if (resolved.member_login_mode !== "mobile") {
      return json({ error: SR_UNSUPPORTED_MESSAGE }, 403);
    }

    if (action === "resolve" || action === "info") {
      return json({ canteen_name: resolved.canteen_name }, 200);
    }

    // action === "join"
    // Ignore any client-supplied canteen_id, role, status, password, or admin_role.
    const canteenId = String(resolved.canteen_id);
    const rawName = body.full_name !== undefined ? body.full_name : body.name;
    const fullName = validateName(rawName);
    if (!fullName) {
      return json({ error: "Please enter your full name (1 to 100 characters)." }, 400);
    }

    const rawMobile = body.mobile_number !== undefined ? body.mobile_number : body.mobile;
    const mobile = normalizeMobile(typeof rawMobile === "string" ? rawMobile : "");
    if (!validMobile(mobile)) {
      return json({ error: "Please enter a valid 10-digit mobile number." }, 400);
    }

    const { data: existingRows, error: existingError } = await admin
      .from("profiles")
      .select("id,role,status,canteen_id,mobile_number_normalized")
      .eq("mobile_number_normalized", mobile);

    if (existingError) {
      return json({ error: "Unable to validate mobile number right now. Please try again." }, 500);
    }

    const existing = existingRows || [];
    const active = existing.find((p: any) => p.status === "active");
    if (active) {
      return json({ error: duplicateMessageForExisting(active, canteenId) }, 409);
    }
    if (existing.length > 0) {
      // Previously deleted or blocked member: do not auto-restore or recreate via public QR.
      return json({ error: DELETED_OR_BLOCKED_MESSAGE }, 409);
    }

    const email = `${mobile}@gocanteen.local`;
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password: mobile,
      email_confirm: true,
      app_metadata: { role: "employee", member_login_mode: "mobile" },
      user_metadata: { mobile_number: mobile, full_name: fullName },
    });

    if (createError || !created?.user) {
      if (/already|exists|duplicate/i.test(createError?.message || "")) {
        const { data: currentRows } = await admin
          .from("profiles")
          .select("id,role,status,canteen_id")
          .eq("mobile_number_normalized", mobile);
        const currentActive = (currentRows || []).find((p: any) => p.status === "active");
        if (currentActive) {
          return json({ error: duplicateMessageForExisting(currentActive, canteenId) }, 409);
        }
        return json({ error: GENERIC_DUPLICATE_MESSAGE }, 409);
      }
      return json({ error: "Unable to complete registration right now. Please try again." }, 400);
    }

    const internalCode = `MOBILE-${created.user.id.replace(/-/g, "")}`;
    const { error: insertError } = await admin.from("profiles").insert({
      id: created.user.id,
      employee_code: internalCode,
      sr_number: null,
      full_name: fullName,
      mobile_number: mobile,
      role: "employee",
      status: "active",
      is_first_login: true,
      canteen_id: canteenId,
      onboarding_completed: true,
    });

    if (insertError) {
      await admin.auth.admin.deleteUser(created.user.id);
      if (insertError.code === "23505") {
        const { data: currentRows } = await admin
          .from("profiles")
          .select("id,role,status,canteen_id")
          .eq("mobile_number_normalized", mobile);
        const currentActive = (currentRows || []).find((p: any) => p.status === "active");
        if (currentActive) {
          return json({ error: duplicateMessageForExisting(currentActive, canteenId) }, 409);
        }
        return json({ error: GENERIC_DUPLICATE_MESSAGE }, 409);
      }
      return json({ error: "Unable to complete registration right now. Please try again." }, 400);
    }

    return json({ ok: true }, 200);
  } catch {
    return json({ error: "Unable to complete registration right now. Please try again." }, 500);
  }
});
