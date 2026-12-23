/**
 * Cutting a supplier's items by the account they were bought for.
 *
 * A supplier is not used by one customer. The same يرد حديد delivers to
 * several projects at once, and the only figure the pages used to show
 * was the supplier's whole history — which answers "how much have we
 * taken from them", never "how much of that was for this project".
 * Everything here answers the second question.
 *
 * Nothing is converted and nothing is added across currencies: a group's
 * value is a split, exactly as the item lines were written.
 */

import { FEATURES } from "../config/features";
import { Currency, sumByCurrency } from "./currency";

/**
 * Items whose order was deleted have no account at all — the customer is
 * read through the order, so when that is gone there is nothing to read.
 * They are still real money, so they get a key of their own rather than
 * being dropped or folded into a real account.
 */
export const UNASSIGNED = "__unassigned__";

/** The word for the account side. Where a record can be marked as a
 *  funded project, "العميل" alone would be wrong for half the list. */
export const ACCOUNT_LABEL = FEATURES.projectAccounts
  ? "العميل / المشروع"
  : "العميل";

export const ACCOUNT_LABEL_ALL = FEATURES.projectAccounts
  ? "جميع العملاء والمشاريع"
  : "جميع العملاء";

export interface AccountItem {
  customerId?: string;
  customerName?: string;
}

export function accountKeyOf(item: AccountItem): string {
  return item.customerId || UNASSIGNED;
}

/**
 * The accounts present in a set of items, as filter options.
 *
 * Always build this from the UNFILTERED items: an option list derived
 * from the filtered ones empties itself the moment a filter is picked,
 * leaving no way back.
 */
export function accountOptions(
  items: AccountItem[]
): Array<{ value: string; label: string }> {
  const names = new Map<string, string>();
  items.forEach((item) => {
    const key = accountKeyOf(item);
    if (!names.has(key)) names.set(key, item.customerName || "غير محدد");
  });
  return [
    { value: "all", label: ACCOUNT_LABEL_ALL },
    ...Array.from(names, ([value, label]) => ({ value, label })).sort((a, b) =>
      a.label.localeCompare(b.label, "ar")
    ),
  ];
}

/**
 * Arabic counts a noun four different ways. "3 حساب" is wrong in a way
 * every reader notices, and these figures are read daily.
 */
export interface CountForms {
  /** 1 */ one: string;
  /** 2 */ two: string;
  /** 3–10 */ few: string;
  /** 11+ */ many: string;
}

export const ITEM_FORMS: CountForms = {
  one: "عنصر واحد",
  two: "عنصران",
  few: "عناصر",
  many: "عنصراً",
};

export const ACCOUNT_FORMS: CountForms = FEATURES.projectAccounts
  ? { one: "حساب واحد", two: "حسابان", few: "حسابات", many: "حساباً" }
  : { one: "عميل واحد", two: "عميلان", few: "عملاء", many: "عميلاً" };

export const ORDER_FORMS: CountForms = {
  one: "طلب واحد",
  two: "طلبان",
  few: "طلبات",
  many: "طلباً",
};

export function countLabel(n: number, forms: CountForms): string {
  if (n === 1) return forms.one;
  if (n === 2) return forms.two;
  if (n >= 3 && n <= 10) return `${n} ${forms.few}`;
  return `${n} ${forms.many}`;
}

export type GroupBy = "customer" | "order";

export interface BreakdownItem extends AccountItem {
  orderId?: string;
  orderTitle?: string;
  /** False when the order document is gone — the item outlived it. */
  orderExists?: boolean;
  orderDate?: string;
  totalPrice?: number;
  currency?: unknown;
}

/** One line of the breakdown: an account, or an order. */
export interface BreakdownGroup {
  key: string;
  name: string;
  /** On the order cut: which account that order belongs to. */
  subtitle?: string;
  date?: string;
  orderId?: string;
  orderExists?: boolean;
  count: number;
  totals: Array<{ currency: Currency; total: number }>;
}

/**
 * Groups are ordered by the biggest figure they carry, in whichever
 * currency that is. Currencies are never added together — this only
 * decides which row is read first, and each row prints every currency it
 * holds.
 */
function weightOf(totals: BreakdownGroup["totals"]): number {
  return totals.reduce((max, t) => Math.max(max, Math.abs(t.total)), 0);
}

export function buildBreakdown(
  items: BreakdownItem[],
  groupBy: GroupBy
): BreakdownGroup[] {
  const byCustomer = groupBy === "customer";
  const groups = new Map<
    string,
    { meta: Omit<BreakdownGroup, "count" | "totals">; items: BreakdownItem[] }
  >();

  items.forEach((item) => {
    const key = byCustomer ? accountKeyOf(item) : item.orderId || UNASSIGNED;
    let group = groups.get(key);
    if (!group) {
      group = {
        meta: {
          key,
          name: byCustomer
            ? item.customerName || "غير محدد"
            : item.orderExists === false
            ? "طلب محذوف"
            : item.orderTitle || "طلب بدون عنوان",
          subtitle: byCustomer ? undefined : item.customerName,
          date: byCustomer ? undefined : item.orderDate,
          orderId: byCustomer ? undefined : item.orderId,
          orderExists: byCustomer ? undefined : item.orderExists,
        },
        items: [],
      };
      groups.set(key, group);
    }
    group.items.push(item);
  });

  return Array.from(groups.values())
    .map(({ meta, items: own }) => ({
      ...meta,
      count: own.length,
      totals: sumByCurrency(
        own.map((item) => ({
          amount: Number(item.totalPrice) || 0,
          currency: item.currency,
        }))
      ),
    }))
    .sort(
      (a, b) =>
        weightOf(b.totals) - weightOf(a.totals) ||
        a.name.localeCompare(b.name, "ar")
    );
}
