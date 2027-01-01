import { getMessages } from "@/lib/i18n/server";
import { PageHeader } from "@/components/app-ui";
import { getProfile } from "@/lib/data/documents";
import { requireUser } from "@/lib/supabase/server";
import { ItemForm } from "../item-form";

export default async function NewItem() {
  const { supabase, user } = await requireUser();
  const profile = await getProfile(supabase, user.id);
  return (
    <>
      <PageHeader title={(await getMessages()).items.newTitle} />
      <ItemForm vatRegistered={profile?.vat_registered ?? true} />
    </>
  );
}
