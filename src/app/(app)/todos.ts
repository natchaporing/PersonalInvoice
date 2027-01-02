import "server-only";
import { type TodoGroup, todoGroups } from "@/lib/domain/todos";
import type { requireUser } from "@/lib/supabase/server";
import { unpaidCommissions } from "./payees/unpaid";

type Supa = Awaited<ReturnType<typeof requireUser>>["supabase"];

/** Loads what the to-do list on the home page is built from. */
export async function loadTodos(supabase: Supa, paidByDoc: Map<string, number>, today: string): Promise<TodoGroup[]> {
  const [{ data: docs }, { data: linked }, { data: installments }, commissions] = await Promise.all([
    supabase
      .from("documents")
      .select("id, doc_type, status, number, due_date, total, net_receivable, customer_snapshot, customers(name_th)")
      .or("status.in.(draft,issued),and(status.eq.paid,doc_type.eq.invoice)")
      .order("created_at", { ascending: false })
      .limit(2000),
    supabase
      .from("documents")
      .select("id, doc_type, status, number, total, installment_id, source_document_id")
      .neq("status", "void")
      .or("installment_id.not.is.null,source_document_id.not.is.null")
      .limit(5000),
    supabase.from("installments").select("id, quotation_id, position, amount").limit(5000),
    unpaidCommissions(supabase),
  ]);
  return todoGroups({
    docs: (docs ?? []).map((d) => ({ ...d, customer: (d.customer_snapshot as { name_th?: string } | null)?.name_th ?? d.customers?.name_th ?? "—" })),
    paidByDoc,
    receipted: new Set((linked ?? []).map((d) => d.source_document_id).filter((x): x is string => !!x)),
    installments: installments ?? [],
    installmentDocs: linked ?? [],
    // A part whose installment the client has not paid is not due yet.
    commissions: commissions.filter((c) => c.part?.clientPaid !== false),
    today,
  });
}
