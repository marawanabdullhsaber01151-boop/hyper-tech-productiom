export interface PortalMember {
  id: number;
  isOwner: boolean;
  roleKey: string;
  roleName?: string;
  permissions: string[];
  limits: Record<string, number | undefined>;
}
export interface PortalCustomer {
  id: number;
  fullName: string;
  phone: string;
  email: string | null;
  companyName: string;
  city?: string | null;
  address?: string | null;
}
export interface PriceInquiry {
  id: number;
  bomRecipeId: number;
  productName: string;
  requestedQty: string;
  suggestedPrice: string | null;
  finalPrice: string | null;
  status: "pending" | "answered" | string;
  createdAt: string;
  answeredAt: string | null;
}
export interface CompanyChoice {
  companyId: number;
  companyName: string;
  roleName: string;
  isOwner: boolean;
}
export interface LoginPayload {
  token: string;
  rememberMe: boolean;
  customer: PortalCustomer;
  member: PortalMember;
  mustChangePassword: boolean;
}
export interface LoginChoice {
  needsCompanyChoice: true;
  choiceToken: string;
  companies: CompanyChoice[];
}
export interface Product {
  id: number;
  productCode: string;
  productName: string;
  baseUnit?: string;
  description: string | null;
  primaryImage: string | null;
  orderCount: number;
  cartonConversion?: { cartonUnit: string; piecesPerCarton: number } | null;
}
export interface ProductDetail extends Product {
  componentsCount: number;
  secondaryImages: string[];
  featuredIngredients: Array<{ name?: string; materialName?: string; imageData?: string | null; image?: string | null }>;
  cartonConversion: { cartonUnit: string; piecesPerCarton: number } | null;
}
export interface CartItem {
  id: number;
  recipeId: number;
  productName: string;
  productCode: string;
  qty: string;
  available: boolean;
  cartonConversion?: { cartonUnit: string; piecesPerCarton: number } | null;
}
export interface TimelineStep {
  key: string;
  label: string;
  state: "reached" | "current" | "upcoming";
  at: string | null;
}
export interface OrderItem {
  id: number;
  orderNumber: string;
  productName: string;
  productCode: string | null;
  bomRecipeId: number | null;
  qty: string;
  unit: string;
  piecesPerCarton?: number | null;
  paymentTerms?: string | null;
  workflowStatus: string;
  referenceLineTotal: string | null;
  suggestedDueDate: string | null;
  timeline: TimelineStep[];
  rejection: { type: string; reason: string | null } | null;
  canCancel: boolean;
  lateCancel: boolean;
  submittedBy: { memberId: number; name: string | null; isMe: boolean } | null;
}
export type RollupStatus = "all_cancelled" | "needs_attention" | "all_completed" | "in_progress" | "pending_review";
export interface OrderBatch {
  batchRef: string;
  createdAt: string;
  overallStatus: RollupStatus;
  items: OrderItem[];
  /** 58: تقييم الطلب بعد التسليم (لو اتقيّم) وهل العضو ده يقدر يقيّم دلوقتي. */
  feedback?: { stars: number; comment: string | null; createdAt: string } | null;
  canRate?: boolean;
  review: { status: string; replyMessage: string | null; rejectReason: string | null; expectedDelivery: string | null } | null;
}
export interface Paged<T> {
  data: T[];
  pagination: { page: number; limit: number; hasMore: boolean };
}
export interface PortalNotification {
  id: number;
  type: string;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
  referenceType: string | null;
  referenceId: number | null;
}
export interface PortalSessionInfo {
  id: number;
  deviceLabel: string;
  ipAddress: string | null;
  lastActiveAt: string;
  current: boolean;
}
export interface ChannelsInfo {
  channels: Array<{ id: number; type: string; masked: string; verified: boolean; primary: boolean }>;
  recoveryCodesLeft: number;
  telegramBot: string | null;
}

export interface TeamMember {
  memberId: number;
  userId: number;
  status: "active" | "suspended" | "invited" | "pending_approval";
  isOwner: boolean;
  joinedVia: string;
  title: string | null;
  lastActiveAt: string | null;
  roleKey: string;
  roleName: string;
  fullName: string;
  phone: string;
  email: string | null;
}
export interface TeamRole {
  id: number;
  key: string;
  name: string;
  description: string | null;
  permissions: string[];
  isSystem: boolean;
}
export interface CompanyInfo {
  company: { id: number; companyName: string; city: string | null };
  joinCode: { code: string; expiresAt: string | null; maxUses: number | null; uses: number } | null;
  settings: Record<string, unknown>;
}
export interface AuditEvent {
  id: number;
  action: string;
  actorMemberId: number | null;
  actorLabel: string | null;
  createdAt: string;
}

/** سعر متفق عليه للعميل (45ب). */
export interface PortalAgreement {
  id: number;
  bomRecipeId: number;
  productName: string;
  unitPrice: string;
  validFrom: string;
  validUntil: string;
  status: "active" | "upcoming";
}

/** عرض سعر وصل للعميل (45أ). */
export interface PortalQuote {
  id: number;
  quoteNumber: string;
  status: "sent" | "ordered" | "declined" | "cancelled" | "expired";
  validUntil: string;
  notes: string | null;
  sentAt: string | null;
  decidedAt: string | null;
  declineReason: string | null;
  batchRef: string | null;
  total: string;
  lines: Array<{ bomRecipeId: number; productName: string; qty: string; unitPrice: string }>;
}
