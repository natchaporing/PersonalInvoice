import { notFound } from "next/navigation";
import { PageHeader } from "@/components/app-ui";
import { getProfile } from "@/lib/data/documents";
import { requireUser } from "@/lib/supabase/server";
import { ItemForm } from "../item-form";

export default async function EditItem({ params }: PageProps<"/items/[id]">) {
  const { id } = await params;
  const { supabase, user } = await requireUser();
  const { data: item } = await supabase.from("items").select("*").eq("id", id).maybeSingle();
  if (!item) notFound();
  const profile = await getProfile(supabase, user.id);
  return (
    <>
      <PageHeader title={item.name_th} subtitle={item.name_en ?? undefined} />
      <ItemForm item={item} vatRegistered={profile?.vat_registered ?? true} />
    </>
  );
}
