/**
 * Cheque currencies.
 *
 * The personal-cheques page has stored the currency as an Arabic string
 * ("شيقل جديد" / "دولار") since long before customer cheques had the field,
 * and the CSV import matches on that text. Customer cheques therefore use
 * the same vocabulary rather than ISO codes, so one helper serves both
 * pages and the two data sets stay comparable.
 *
 * Nothing here converts between currencies. A cheque is worth what it says
 * it is worth; totals that would mix currencies are split instead (see
 * `sumByCurrency`). Documents and balances that are inherently shekel-only
 * use `isShekel` to leave foreign amounts out rather than add them in at
 * face value.
 */

export type Currency = "شيقل جديد" | "دولار" | "دينار أردني";

export const DEFAULT_CURRENCY: Currency = "شيقل جديد";

/** Display order: shekel first, it is the default and by far the commonest. */
export const CURRENCIES: Currency[] = ["شيقل جديد", "دولار", "دينار أردني"];

const SYMBOLS: Record<Currency, string> = {
  "شيقل جديد": "₪",
  دولار: "$",
  "دينار أردني": "د.أ ",
};

export const CURRENCY_OPTIONS = CURRENCIES.map((value) => ({
  value,
  label: `${value} (${SYMBOLS[value].trim()})`,
}));

/**
 * Rows written before the field existed have no currency at all; they are
 * shekel, which is also what an unrecognised value falls back to.
 */
export function normalizeCurrency(value: unknown): Currency {
  return CURRENCIES.includes(value as Currency)
    ? (value as Currency)
    : DEFAULT_CURRENCY;
}

export function currencySymbol(value: unknown): string {
  return SYMBOLS[normalizeCurrency(value)];
}

export function isShekel(value: unknown): boolean {
  return normalizeCurrency(value) === DEFAULT_CURRENCY;
}

/**
 * "₪1,000.00" / "$1,000.00" / "د.أ 1,000.00".
 *
 * Built from the plain number formatter rather than Intl's currency style:
 * that style renders JOD as the literal text "JOD" in every locale this app
 * runs in, and puts the minus sign in a different place per currency.
 */
export function formatMoney(amount: number, currency?: unknown): string {
  const value = Number(amount) || 0;
  const body = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(value));
  return `${value < 0 ? "-" : ""}${currencySymbol(currency)}${body}`;
}

interface HasAmount {
  amount?: number;
  currency?: unknown;
}

/**
 * One total per currency actually present, in CURRENCIES order. Never
 * returns an empty list: with no rows at all it reports a zero shekel
 * total, so a summary card always has something to show.
 */
export function sumByCurrency(
  rows: HasAmount[]
): Array<{ currency: Currency; total: number }> {
  const totals = new Map<Currency, number>();
  rows.forEach((row) => {
    const currency = normalizeCurrency(row.currency);
    totals.set(currency, (totals.get(currency) || 0) + (Number(row.amount) || 0));
  });
  const result = CURRENCIES.filter((c) => totals.has(c)).map((currency) => ({
    currency,
    total: totals.get(currency) as number,
  }));
  return result.length > 0
    ? result
    : [{ currency: DEFAULT_CURRENCY, total: 0 }];
}

/** Same split as `sumByCurrency`, joined for a single line of plain text. */
export function formatTotalsByCurrency(
  rows: HasAmount[],
  separator = " + "
): string {
  return sumByCurrency(rows)
    .map(({ currency, total }) => formatMoney(total, currency))
    .join(separator);
}

/**
 * Order items carry their value in `total`, not `amount`, and each line
 * holds its own currency — a single order can mix them — so an order's
 * value is a split, never one number.
 */
export function orderItemsByCurrency(
  items: Array<{ total?: number; currency?: unknown }>
): Array<{ currency: Currency; total: number }> {
  return sumByCurrency(
    items.map((item) => ({
      amount: Number(item.total) || 0,
      currency: item.currency,
    }))
  );
}

/** The part of a set of order items that is in one given currency. */
export function orderItemsTotalIn(
  items: Array<{ total?: number; currency?: unknown }>,
  currency: Currency
): number {
  return items
    .filter((item) => normalizeCurrency(item.currency) === currency)
    .reduce((sum, item) => sum + (Number(item.total) || 0), 0);
}
