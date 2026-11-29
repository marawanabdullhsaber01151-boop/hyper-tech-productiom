/** @format */
/**
 * Database-backed authentication for wholesale portal customers.
 *
 * Portal tokens are opaque reference tokens, not JWTs. Keeping only the
 * reference in the client and the session state in PostgreSQL lets us revoke
 * a session immediately and apply sliding expiry safely.
 */
import { Request, Response, NextFunction } from "express";
import { and, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { db } from "../db";
import {
  portalCustomersTable,
  portalMembersTable,
  portalSessionsTable,
  portalUsersTable,
  type PortalMemberLimits,
} from "../db/schema";
import { loadMemberAccess } from "../lib/portalAccess";
import { resolveSessionIdentity } from "../lib/portalSessionIdentity";
import { shouldTouchSession } from "../lib/sessionTouch";
import { logger } from "../lib/logger";

export interface PortalAuthPayload {
  /** Equals companyId (the company id is the legacy portal_customers.id). */
  portalCustomerId: number;
  phone: string;
  sessionId: number;
  companyId: number;
  userId?: number;
  memberId?: number;
}

/** What the signed-in member may do. Set on every authenticated request. */
export interface PortalAuthContext {
  companyId: number;
  userId: number;
  memberId: number;
  isOwner: boolean;
  roleKey: string;
  permissions: ReadonlySet<string>;
  limits: PortalMemberLimits;
  can(key: string): boolean;
}

export interface CreatePortalSessionOptions {
  userId?: number | null;
  memberId?: number | null;
  rememberMe?: boolean;
  ip?: string | null;
  userAgent?: string | null;
}

export interface PortalSessionAuthRecord {
  id: number;
  portalCustomerId: number;
  phone: string;
  rememberMe: boolean;
  expiresAt: Date;
  userId?: number | null;
  memberId?: number | null;
}

export interface PortalSessionStore {
  createSession(
    portalCustomerId: number,
    options: CreatePortalSessionOptions,
    now: Date,
  ): Promise<string>;
  findAndTouch(
    sessionToken: string,
    now: Date,
  ): Promise<PortalSessionAuthRecord | null>;
  revokeSession(sessionToken: string, now: Date): Promise<boolean>;
}

declare global {
  namespace Express {
    interface Request {
      portalCustomer?: PortalAuthPayload;
      portalAuth?: PortalAuthContext;
    }
  }
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * ONE_DAY_MS;

function sessionLifetimeMs(rememberMe: boolean): number {
  return rememberMe ? THIRTY_DAYS_MS : ONE_DAY_MS;
}

/**
 * سقف مطلق لعمر الجلسة من وقت إنشائها (OWASP Session Management Cheat Sheet: idle + absolute timeout).
 * قبل كده التمديد المنزلق كان ممكن يخلّي توكن مسروق صالح للأبد طول ما حد بيستخدمه.
 */
export const PORTAL_ABSOLUTE_MAX_MS = { remember: 90 * ONE_DAY_MS, normal: 7 * ONE_DAY_MS } as const;

export function absoluteExpiry(createdAt: Date, rememberMe: boolean): Date {
  return new Date(createdAt.getTime() + (rememberMe ? PORTAL_ABSOLUTE_MAX_MS.remember : PORTAL_ABSOLUTE_MAX_MS.normal));
}

/**
 * التوكن الخام عند العميل بس. في القاعدة بنخزّن SHA-256 له (OWASP ASVS V3.3 / Session Management:
 * لو القاعدة اتسرّبت أو اتقرت من نسخة احتياطية، الهاش لوحده مايتحوّلش لجلسة شغالة).
 * التوكن 256 بت عشوائي، فهاش سريع كفاية (مش محتاج bcrypt). البادئة h1: بتفرّق عن الجلسات القديمة المخزّنة خام.
 */
export function hashSessionToken(raw: string): string {
  return `h1:${createHash("sha256").update(raw, "utf8").digest("hex")}`;
}

const MAX_TOKEN_LENGTH = 200;

/**
 * Keeps the label deliberately coarse. User-Agent strings are untrusted and
 * should not be copied wholesale into an admin-facing sessions screen.
 */
export function getPortalDeviceLabel(userAgent?: string | null): string | null {
  if (!userAgent) return null;

  const browser =
    /Edg\//i.test(userAgent) ? "Edge"
    : /OPR\//i.test(userAgent) ? "Opera"
    : /Chrome\//i.test(userAgent) && !/Edg\//i.test(userAgent) ? "Chrome"
    : /Firefox\//i.test(userAgent) ? "Firefox"
    : /Safari\//i.test(userAgent) && !/Chrome\//i.test(userAgent) ? "Safari"
    : /MSIE|Trident\//i.test(userAgent) ? "Internet Explorer"
    : "متصفح";

  const platform =
    /Android/i.test(userAgent) ? "Android"
    : /iPhone|iPad|iPod/i.test(userAgent) ? "iOS"
    : /Windows/i.test(userAgent) ? "Windows"
    : /Macintosh|Mac OS/i.test(userAgent) ? "macOS"
    : /Linux/i.test(userAgent) ? "Linux"
    : null;

  return platform ? `${browser} على ${platform}` : browser;
}

const databasePortalSessionStore: PortalSessionStore = {
  async createSession(portalCustomerId, options, now) {
    const rememberMe = options.rememberMe === true;
    const rawToken = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + sessionLifetimeMs(rememberMe));

    const [created] = await db
      .insert(portalSessionsTable)
      .values({
        portalCustomerId,
        companyId: portalCustomerId,
        userId: options.userId ?? null,
        memberId: options.memberId ?? null,
        sessionToken: hashSessionToken(rawToken),
        rememberMe,
        deviceLabel: getPortalDeviceLabel(options.userAgent),
        ipAddress: options.ip ?? null,
        lastActiveAt: now,
        expiresAt,
        createdAt: now,
      })
      .returning({ id: portalSessionsTable.id });

    if (!created) {
      throw new Error("تعذر إنشاء جلسة بوابة العملاء");
    }
    return rawToken;
  },

  async findAndTouch(sessionToken, now) {
    if (!sessionToken || sessionToken.length > MAX_TOKEN_LENGTH) return null;
    const hashed = hashSessionToken(sessionToken);
    const [match] = await db
      .select({
        session: portalSessionsTable,
        customer: {
          id: portalCustomersTable.id,
          phone: portalCustomersTable.phone,
        },
      })
      .from(portalSessionsTable)
      .innerJoin(
        portalCustomersTable,
        eq(portalSessionsTable.portalCustomerId, portalCustomersTable.id),
      )
      .where(
        and(
          // الخام موجود للجلسات القديمة بس (قبل التشفير)؛ بتتحوّل لهاش عند أول استخدام.
          inArray(portalSessionsTable.sessionToken, [hashed, sessionToken]),
          eq(portalCustomersTable.isActive, true),
          isNull(portalSessionsTable.revokedAt),
          gt(portalSessionsTable.expiresAt, now),
        ),
      )
      .limit(1);

    if (!match) return null;
    // السقف المطلق: الجلسة اللي عدّى عليها أكتر من الحد من وقت إنشائها بتنتهي حتى لو لسه بتتستخدم.
    const hardLimit = absoluteExpiry(match.session.createdAt, match.session.rememberMe);
    if (now >= hardLimit) return null;

    const identity = await resolveSessionIdentity(
      { id: match.session.id, userId: match.session.userId, memberId: match.session.memberId },
      match.customer.id,
    );
    if (!identity) return null;
    const { userId, memberId } = identity;

    // تهدئة «آخر نشاط»: قبل كده كل طلب (والإشعارات بتتسحب كل كام ثانية) كان بيعمل UPDATE على نفس صف الجلسة،
    // فتزاحم الكتابة على الصف الواحد كان بيفشّل طلب قراءة سليم (ERR على unread-count). زي الموظفين: مرة في الدقيقة.
    let expiresAt = match.session.expiresAt;
    const legacyRaw = match.session.sessionToken === sessionToken;
    if (legacyRaw || shouldTouchSession(match.session.lastActiveAt, now)) {
      const slid = now.getTime() + sessionLifetimeMs(match.session.rememberMe);
      const nextExpiry = new Date(Math.min(slid, hardLimit.getTime()));
      try {
        const [touched] = await db
          .update(portalSessionsTable)
          .set(legacyRaw ? { lastActiveAt: now, expiresAt: nextExpiry, sessionToken: hashed } : { lastActiveAt: now, expiresAt: nextExpiry })
          .where(
            and(
              eq(portalSessionsTable.id, match.session.id),
              isNull(portalSessionsTable.revokedAt),
              gt(portalSessionsTable.expiresAt, now),
            ),
          )
          .returning({ id: portalSessionsTable.id });
        // التحديث الشرطي بيقفل سباق صغير: الجلسة اتلغت أو انتهت بين القراءة والتحديث.
        if (!touched) return null;
        expiresAt = nextExpiry;
      } catch (error) {
        // الجلسة اتحقق منها لسه من لحظة. فشل تحديث «آخر نشاط» (ضغط/قفل مؤقت) مايبقاش سبب إن العميل يتسجّل خروجه أو الطلب يفشل.
        const rawCause = (error as { cause?: unknown } | null)?.cause;
        const cause = rawCause instanceof Error ? rawCause.message : undefined;
        logger.warn("تعذر تحديث آخر نشاط لجلسة البوابة (تم تجاهله)", { error: error instanceof Error ? error.message : String(error), cause });
      }
    }

    return {
      id: match.session.id,
      portalCustomerId: match.customer.id,
      phone: match.customer.phone,
      rememberMe: match.session.rememberMe,
      expiresAt,
      userId,
      memberId,
    };
  },

  async revokeSession(sessionToken) {
    const [revoked] = await db
      .update(portalSessionsTable)
      .set({ revokedAt: new Date() })
      .where(
        and(
          inArray(portalSessionsTable.sessionToken, [hashSessionToken(sessionToken), sessionToken]),
          isNull(portalSessionsTable.revokedAt),
        ),
      )
      .returning({ id: portalSessionsTable.id });
    return Boolean(revoked);
  },
};

export async function createPortalSession(
  portalCustomerId: number,
  options: CreatePortalSessionOptions = {},
  store: PortalSessionStore = databasePortalSessionStore,
): Promise<string> {
  return store.createSession(portalCustomerId, options, new Date());
}

export async function revokePortalSession(
  sessionToken: string,
  store: PortalSessionStore = databasePortalSessionStore,
): Promise<boolean> {
  return store.revokeSession(sessionToken, new Date());
}

type PortalSessionUpdateExecutor = Pick<typeof db, "update">;

export async function revokeAllPortalSessions(
  portalCustomerId: number,
  executor: PortalSessionUpdateExecutor = db,
  now = new Date(),
): Promise<number> {
  const revoked = await executor
    .update(portalSessionsTable)
    .set({ revokedAt: now })
    .where(
      and(
        eq(portalSessionsTable.portalCustomerId, portalCustomerId),
        isNull(portalSessionsTable.revokedAt),
      ),
    )
    .returning({ id: portalSessionsTable.id });

  return revoked.length;
}

/** Revokes every session of one person (all companies), optionally keeping one. */
export async function revokeUserSessions(
  userId: number,
  executor: PortalSessionUpdateExecutor = db,
  exceptSessionId?: number,
  now = new Date(),
): Promise<number> {
  const conditions = [
    eq(portalSessionsTable.userId, userId),
    isNull(portalSessionsTable.revokedAt),
  ];
  if (exceptSessionId !== undefined) {
    conditions.push(ne(portalSessionsTable.id, exceptSessionId));
  }
  const revoked = await executor
    .update(portalSessionsTable)
    .set({ revokedAt: now })
    .where(and(...conditions))
    .returning({ id: portalSessionsTable.id });
  return revoked.length;
}

/** Revokes the sessions a member holds in one company (suspend / remove). */
export async function revokeMemberSessions(
  memberId: number,
  executor: PortalSessionUpdateExecutor = db,
  now = new Date(),
): Promise<number> {
  const revoked = await executor
    .update(portalSessionsTable)
    .set({ revokedAt: now })
    .where(
      and(
        eq(portalSessionsTable.memberId, memberId),
        isNull(portalSessionsTable.revokedAt),
      ),
    )
    .returning({ id: portalSessionsTable.id });
  return revoked.length;
}

export function getAuthenticatedPortalCustomerId(
  req: Pick<Request, "portalCustomer">,
): number {
  const portalCustomerId = req.portalCustomer?.portalCustomerId;
  if (
    typeof portalCustomerId !== "number" ||
    !Number.isSafeInteger(portalCustomerId) ||
    portalCustomerId <= 0
  ) {
    throw Object.assign(new Error("جلسة بوابة العملاء غير صالحة"), {
      status: 401,
      code: "INVALID_PORTAL_CUSTOMER_SESSION",
    });
  }
  return portalCustomerId;
}

export function createPortalAuthMiddleware(
  store: PortalSessionStore = databasePortalSessionStore,
) {
  return async function portalAuth(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res
        .status(401)
        .json({ error: { message: "غير مصرح — يرجى تسجيل الدخول" } });
      return;
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      res
        .status(401)
        .json({ error: { message: "غير مصرح — يرجى تسجيل الدخول" } });
      return;
    }

    try {
      const session = await store.findAndTouch(token, new Date());
      if (!session) {
        res
          .status(401)
          .json({ error: { message: "الجلسة منتهية — يرجى تسجيل الدخول مجدداً" } });
        return;
      }

      req.portalCustomer = {
        portalCustomerId: session.portalCustomerId,
        companyId: session.portalCustomerId,
        phone: session.phone,
        sessionId: session.id,
        userId: session.userId ?? undefined,
        memberId: session.memberId ?? undefined,
      };
      if (session.memberId && session.userId) {
        const access = await loadMemberAccess(session.memberId);
        if (!access) {
          res.status(401).json({
            error: { message: "الجلسة منتهية — يرجى تسجيل الدخول مجدداً" },
          });
          return;
        }
        req.portalAuth = {
          companyId: session.portalCustomerId,
          userId: session.userId,
          memberId: session.memberId,
          isOwner: access.isOwner,
          roleKey: access.roleKey,
          permissions: access.permissions,
          limits: access.limits,
          can: (key: string) => access.permissions.has(key),
        };
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requirePortalAuth = createPortalAuthMiddleware();

/**
 * Requires ALL the given permissions. Must run after requirePortalAuth.
 * 403 never reveals whether the thing exists.
 */
export function requirePortalPermission(...keys: string[]) {
  return function portalPermissionGuard(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    const auth = req.portalAuth;
    if (!auth || !keys.every((k) => auth.can(k))) {
      res.status(403).json({
        error: {
          code: "PORTAL_PERMISSION_DENIED",
          message: "مفيش عندك صلاحية للحاجة دي",
        },
      });
      return;
    }
    next();
  };
}
