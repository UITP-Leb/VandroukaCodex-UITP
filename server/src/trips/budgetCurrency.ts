/** Currency of a trip budget: the common limit, totals in one currency and the switch to another one. */
import { z } from "zod";
import type { DbClient } from "../db.js";
import { conversionStamp, convertCurrency } from "../lib/currency.js";

export const budgetCurrencySchema = z.enum(["BYN", "RUB", "USD", "EUR"]);

const BUDGET_CAP_BYN = 1_000_000;

/** One limit for every currency. A rounded conversion of the limit itself still fits. */
export function exceedsBudgetCap(amount: number, currency: string): boolean {
  if (currency === "BYN") return amount > BUDGET_CAP_BYN;
  return Math.floor(convertCurrency(amount, currency, "BYN")) > BUDGET_CAP_BYN;
}

type ExpenseMoney = {
  amount: string | number;
  currency: string | null;
  normalized_amount_byn: string | number | null;
};

/**
 * An expense, or a share of it, in the currency of the budget. An expense in
 * another currency counts at the rate of the day it was recorded.
 */
export function inBudgetCurrency(expense: ExpenseMoney, currency: string, share = Number(expense.amount)): number {
  if (!expense.currency || expense.currency === currency) return share;
  const amount = Number(expense.amount);
  const converted = expense.normalized_amount_byn !== null && amount > 0
    ? convertCurrency((share * Number(expense.normalized_amount_byn)) / amount, "BYN", currency)
    : convertCurrency(share, expense.currency, currency);
  return Math.round(converted * 100) / 100;
}

export async function recalculateBudgetCategoriesInTx(
  client: DbClient,
  tripId: string,
  currency: string
): Promise<void> {
  await client.query(
    `INSERT INTO budget_categories (trip_id, id, limit_amount, spent_amount)
     SELECT $1, e.category_id, 0, 0
     FROM budget_expenses e
     WHERE e.trip_id = $1
     GROUP BY e.category_id
     ON CONFLICT (trip_id, id) DO NOTHING`,
    [tripId]
  );
  const expenses = await client.query<ExpenseMoney & { category_id: string }>(
    "SELECT category_id, amount, currency, normalized_amount_byn FROM budget_expenses WHERE trip_id = $1",
    [tripId]
  );
  const spent = new Map<string, number>();
  for (const expense of expenses.rows) {
    spent.set(expense.category_id, (spent.get(expense.category_id) ?? 0) + inBudgetCurrency(expense, currency));
  }
  await client.query(
    `UPDATE budget_categories c
     SET spent_amount = COALESCE((
       SELECT s.amount FROM unnest($2::text[], $3::numeric[]) AS s(id, amount) WHERE s.id = c.id
     ), 0)
     WHERE c.trip_id = $1`,
    [tripId, [...spent.keys()], [...spent.values()].map((amount) => amount.toFixed(2))]
  );
}

type OriginRow = {
  item: string;
  amount: string;
  currency: string;
  converted_amount: string;
  converted_currency: string;
};

/**
 * Switches the whole budget of a trip: the plan, category and personal limits,
 * expenses and shares. The caller holds the trip lock. An amount nobody has
 * edited since the previous switch is converted from what was entered. An
 * administrator is not a user of the application: the actor is null then.
 */
export async function changeBudgetCurrencyInTx(
  client: DbClient,
  input: { tripId: string; from: string; to: string; actorUserId: string | null }
): Promise<void> {
  const { tripId, from, to, actorUserId } = input;
  const conversion = conversionStamp();
  const stored = await client.query<OriginRow>(
    `SELECT item, amount, currency, converted_amount, converted_currency
     FROM budget_currency_origins WHERE trip_id = $1`,
    [tripId]
  );
  const known = new Map(stored.rows.map((row) => [row.item, row]));
  const origins = new Map<string, { amount: number; currency: string; converted: number }>();
  const convert = (item: string, value: number, currency: string = from): number => {
    const row = known.get(item);
    const origin = row && Number(row.converted_amount) === value && row.converted_currency === currency
      ? { amount: Number(row.amount), currency: row.currency }
      : { amount: value, currency };
    const converted = convertCurrency(origin.amount, origin.currency, to);
    origins.set(item, { ...origin, converted });
    return converted;
  };

  const plan = await client.query<{ total_budget: string; planned: unknown; planned_currency: string | null }>(
    `SELECT total_budget, creation_state_json->'budgetAmount' AS planned,
            creation_state_json->>'budgetCurrency' AS planned_currency
     FROM trips WHERE id = $1`,
    [tripId]
  );
  const { total_budget: totalBudget, planned, planned_currency: plannedCurrency } = plan.rows[0]!;
  await client.query("UPDATE trips SET total_budget = $1, currency = $2, updated_at = now() WHERE id = $3", [
    convert("plan", Number(totalBudget)),
    to,
    tripId,
  ]);
  // The wizard keeps its own copy of the plan, which chat and Alesya also read.
  const plannedIn = budgetCurrencySchema.safeParse(plannedCurrency);
  if (typeof planned === "number" && plannedIn.success && plannedIn.data !== to) {
    await client.query(
      `UPDATE trips SET creation_state_json = creation_state_json
         || jsonb_build_object('budgetAmount', $1::numeric, 'budgetCurrency', $2::text)
       WHERE id = $3`,
      [convert("wizard-plan", planned, plannedIn.data), to, tripId]
    );
  }

  const expenses = await client.query<{ id: string; amount: string; currency: string | null }>(
    "SELECT id, amount, currency FROM budget_expenses WHERE trip_id = $1 FOR UPDATE",
    [tripId]
  );
  for (const expense of expenses.rows) {
    const expenseCurrency = expense.currency || from;
    const nextAmount = convert(`expense:${expense.id}`, Number(expense.amount), expenseCurrency);
    await client.query(
      `UPDATE budget_expenses
       SET amount = $1, currency = $2, conversion_source = $6,
           conversion_date = $7, updated_by = $3,
           updated_at = now(), revision = revision + 1
       WHERE id = $4 AND trip_id = $5`,
      [nextAmount, to, actorUserId, expense.id, tripId, conversion.source, conversion.date]
    );
    const allocations = await client.query<{ participant_user_id: string; amount: string }>(
      `SELECT participant_user_id, amount FROM budget_expense_allocations
       WHERE expense_id = $1 ORDER BY participant_user_id FOR UPDATE`,
      [expense.id]
    );
    const shares = allocations.rows.map((allocation) => {
      const item = `share:${expense.id}:${allocation.participant_user_id}`;
      return {
        item,
        userId: allocation.participant_user_id,
        amount: convert(item, Number(allocation.amount), expenseCurrency),
      };
    });
    // Rounded shares may differ from the rounded expense by a few cents.
    let cents = Math.round((nextAmount - shares.reduce((sum, share) => sum + share.amount, 0)) * 100);
    for (let index = 0; cents !== 0 && shares.length > 0; index = (index + 1) % shares.length) {
      const share = shares[index]!;
      const step = Math.sign(cents);
      if (share.amount + step / 100 < 0) continue;
      share.amount = Math.round(share.amount * 100 + step) / 100;
      origins.get(share.item)!.converted = share.amount;
      cents -= step;
    }
    for (const share of shares) {
      await client.query(
        `UPDATE budget_expense_allocations SET amount = $1, updated_at = now()
         WHERE expense_id = $2 AND participant_user_id = $3`,
        [share.amount, expense.id, share.userId]
      );
    }
  }

  const personalRows = await client.query<{
    user_id: string;
    total_limit: string;
    category_limits_json: Record<string, number> | null;
  }>(
    "SELECT user_id, total_limit, category_limits_json FROM trip_personal_budgets WHERE trip_id = $1 FOR UPDATE",
    [tripId]
  );
  for (const personal of personalRows.rows) {
    const limits = Object.fromEntries(
      Object.entries(personal.category_limits_json ?? {}).map(([id, limit]) => [
        id,
        convert(`personal:${personal.user_id}:${id}`, Number(limit)),
      ])
    );
    await client.query(
      `UPDATE trip_personal_budgets
       SET total_limit = $1, category_limits_json = $2::jsonb, updated_at = NOW()
       WHERE trip_id = $3 AND user_id = $4`,
      [
        convert(`personal:${personal.user_id}`, Number(personal.total_limit)),
        JSON.stringify(limits),
        tripId,
        personal.user_id,
      ]
    );
  }

  const categories = await client.query<{ id: string; limit_amount: string }>(
    "SELECT id, limit_amount FROM budget_categories WHERE trip_id = $1 FOR UPDATE",
    [tripId]
  );
  for (const category of categories.rows) {
    await client.query("UPDATE budget_categories SET limit_amount = $1 WHERE trip_id = $2 AND id = $3", [
      convert(`category:${category.id}`, Number(category.limit_amount)),
      tripId,
      category.id,
    ]);
  }

  await client.query("DELETE FROM budget_currency_origins WHERE trip_id = $1", [tripId]);
  for (const [item, origin] of origins) {
    await client.query(
      `INSERT INTO budget_currency_origins (trip_id, item, amount, currency, converted_amount, converted_currency)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tripId, item, origin.amount, origin.currency, origin.converted, to]
    );
  }
}
