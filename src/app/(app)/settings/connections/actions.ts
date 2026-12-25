"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/lib/domain/forms";
import { getMessages } from "@/lib/i18n/server";
import { requireUser } from "@/lib/supabase/server";

export async function disconnect(id: string): Promise<FormState> {
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("mcp_revoke_grant", { p_id: id });
  if (error) return { error: error.message };
  revalidatePath("/settings/connections");
  return { message: (await getMessages()).mcp.disconnected };
}
