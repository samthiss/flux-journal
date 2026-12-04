import { getChecklistItems } from "@/lib/actions/checklist";
import ChecklistTabs from "@/components/ChecklistTabs";

export const dynamic = "force-dynamic";

/**
 * La checklist, remise le 04.12.2026.
 *
 * Cette adresse avait servi de page News, puis était devenue une redirection
 * vers le Trading Plan le 30.11. Les lignes du trader n'ont jamais été
 * touchées — elles sont dans `ChecklistItem` — et `ChecklistClient` non plus.
 * Seule la page qui les montait manquait.
 */
export default async function ChecklistPage() {
  /*
    Les lignes passent ENTIÈRES. Les réduire à quatre champs avait fait
    disparaître les idées de trade, les catégories et les listes de choix : la
    ligne s'affichait, et ce qui pend dessous n'existait plus.
  */
  const items = await getChecklistItems();
  return <ChecklistTabs items={items} />;
}
