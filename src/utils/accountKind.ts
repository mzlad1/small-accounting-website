/**
 * What kind of account a customer record is.
 *
 * The app was built around one relationship: you deliver work, the
 * customer owes you for it, the customer pays. That is a `customer`.
 *
 * Some records are not that. A `project` is funded: an investor hands
 * over money and it is spent on materials, labour and tools. The two
 * sides mean the opposite things — what the ledger calls an "order" is
 * money going OUT, and a "payment" is money coming IN — and users were
 * inverting records by hand to get the breakdown on the side they needed,
 * which left the same party entered twice in opposite directions.
 *
 * Nothing about the data or the arithmetic changes here. A project's
 * orders are still orders and its payments are still payments; only the
 * words around them change, per record, so a funded project reads as what
 * it is without disturbing the ordinary customers in the same book.
 */

export type AccountKind = "customer" | "project";

export const DEFAULT_ACCOUNT_KIND: AccountKind = "customer";

export interface AccountTerms {
  /** The money-out side (stored as orders). */
  orders: string;
  order: string;
  addOrder: string;
  ordersCount: string;
  /** The money-in side (stored as payments). */
  payments: string;
  payment: string;
  addPayment: string;
  /** What the account itself is called. */
  account: string;
}

const CUSTOMER_TERMS: AccountTerms = {
  orders: "الطلبات",
  order: "طلب",
  addOrder: "إضافة طلب",
  ordersCount: "عدد الطلبات",
  payments: "المدفوعات",
  payment: "دفعة",
  addPayment: "إضافة دفعة",
  account: "عميل",
};

const PROJECT_TERMS: AccountTerms = {
  orders: "المصاريف",
  order: "مصروف",
  addOrder: "إضافة مصروف",
  ordersCount: "عدد المصاريف",
  payments: "الوارد",
  payment: "دفعة واردة",
  addPayment: "إضافة وارد",
  account: "مشروع",
};

/** Anything unrecognised, and every record written before the field
 *  existed, is an ordinary customer — which is what they all were. */
export function normalizeAccountKind(value: unknown): AccountKind {
  return value === "project" ? "project" : DEFAULT_ACCOUNT_KIND;
}

export function termsFor(value: unknown): AccountTerms {
  return normalizeAccountKind(value) === "project"
    ? PROJECT_TERMS
    : CUSTOMER_TERMS;
}

export function isProject(value: unknown): boolean {
  return normalizeAccountKind(value) === "project";
}

export const ACCOUNT_KIND_OPTIONS: Array<{
  value: AccountKind;
  label: string;
  hint: string;
}> = [
  {
    value: "customer",
    label: "عميل",
    hint: "يشتري منك: الطلبات عليه، والمدفوعات منه",
  },
  {
    value: "project",
    label: "مشروع",
    hint: "مموَّل: الوارد من المستثمر، والمصاريف تُصرف عليه",
  },
];
