/**
 * An equities subcategory's own page: stocks, ETFs, funds, options and
 * private equity (lib/config/subcategoryPages.ts). It takes
 * /assets/equities/private over from the generic manual-asset page and
 * keeps its "Add asset"; any other slug is a 404.
 */

import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SubcategoryPage } from "@/components/atomic/organisms/subcategory";
import { getSubcategoryPage } from "@/lib/config/subcategoryPages";

export default async function EquitiesSubcategoryPage({
  params,
}: {
  params: Promise<{ subcategory: string }>;
}) {
  const { subcategory } = await params;
  if (!getSubcategoryPage("equities", subcategory)) notFound();

  return (
    // The active tab is read from ?tab=
    <Suspense>
      <SubcategoryPage category="equities" slug={subcategory} />
    </Suspense>
  );
}
