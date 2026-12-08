import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/atomic/molecules/investments/PageHeader";
import { InvestmentSettingsForm } from "@/components/atomic/organisms/settings/InvestmentSettingsForm";

export default async function InvestmentSettingsPage() {
  const t = await getTranslations("settings.investments");
  return (
    <div className="flex flex-col gap-6 pb-10">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <InvestmentSettingsForm />
    </div>
  );
}
