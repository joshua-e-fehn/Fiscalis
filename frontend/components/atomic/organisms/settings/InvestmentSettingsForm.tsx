"use client";

/**
 * Settings > Investments (ENG-402): the thresholds the subcategory pages
 * warn at, from the largest-position warning to the high-TER limit. Each
 * field is entered in its own unit (a percentage, days or months) and
 * saved through onboarding.updateInvestmentSettings; the fields, bounds
 * and defaults are services/settings/investmentSettings.ts. The settings
 * are the viewer's own and apply on team views too.
 */

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check, Loader2, RotateCcw } from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/shadcn/card";
import { Button } from "@/components/ui/shadcn/button";
import { Input } from "@/components/ui/shadcn/input";
import { Label } from "@/components/ui/shadcn/label";
import { Skeleton } from "@/components/ui/shadcn/skeleton";
import { useUpdateInvestmentSettings } from "@/hooks/convex/onboarding";
import { useInvestmentSettings } from "@/hooks/convex/investmentSettings";
import {
  DEFAULT_INVESTMENT_SETTINGS,
  INVESTMENT_SETTING_FIELDS,
  fromInput,
  isValidInvestmentSetting,
  toInput,
  type InvestmentSettingField,
  type InvestmentSettingKey,
  type InvestmentSettings,
} from "@/../services/settings/investmentSettings";

/** The form's text per field, as typed. */
type FormValues = Record<InvestmentSettingKey, string>;

function toForm(settings: InvestmentSettings): FormValues {
  return Object.fromEntries(
    INVESTMENT_SETTING_FIELDS.map((f) => [f.key, String(toInput(f, settings[f.key]))]),
  ) as FormValues;
}

/** The stored value a field's text stands for; null when it is not valid. */
function parseField(field: InvestmentSettingField, text: string): number | null {
  if (text.trim() === "") return null;
  const value = fromInput(field, Number(text));
  return isValidInvestmentSetting(field.key, value) ? value : null;
}

const sameForm = (a: FormValues, b: FormValues) =>
  INVESTMENT_SETTING_FIELDS.every(({ key }) => a[key] === b[key]);

export function InvestmentSettingsForm() {
  const { settings, isLoading } = useInvestmentSettings();
  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </CardContent>
      </Card>
    );
  }
  return <InvestmentSettingsFields initial={toForm(settings)} />;
}

function InvestmentSettingsFields({ initial }: { initial: FormValues }) {
  const t = useTranslations("settings.investments");
  const tActions = useTranslations("common.actions");
  const save = useUpdateInvestmentSettings();

  const [values, setValues] = useState<FormValues>(initial);
  const [isSaving, setIsSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Adopt settings saved elsewhere while the form has no unsaved edits,
  // as Settings > General does
  const [baseline, setBaseline] = useState<FormValues>(initial);
  if (!sameForm(initial, baseline)) {
    setBaseline(initial);
    if (sameForm(values, baseline)) setValues(initial);
  }

  const parsed = INVESTMENT_SETTING_FIELDS.map((field) => ({
    field,
    value: parseField(field, values[field.key]),
  }));
  const invalid = parsed.some((p) => p.value === null);
  const defaults = toForm(DEFAULT_INVESTMENT_SETTINGS);
  const atDefaults = sameForm(values, defaults);

  const update = (key: InvestmentSettingKey, text: string) => {
    setSaved(false);
    setValues((prev) => ({ ...prev, [key]: text }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    setSaveError(null);
    setIsSaving(true);
    try {
      const next = { ...DEFAULT_INVESTMENT_SETTINGS };
      for (const { field, value } of parsed) next[field.key] = value as number;
      await save(next);
      setSaved(true);
    } catch (error) {
      console.error("Failed to save investment settings:", error);
      setSaveError(t("saveFailed"));
    } finally {
      setIsSaving(false);
    }
  };

  /** A stored value in the field's own unit, for the hints. */
  const bound = (field: InvestmentSettingField, value: number) =>
    toInput(field, value);

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("thresholds.title")}</CardTitle>
          <CardDescription>{t("thresholds.description")}</CardDescription>
        </CardHeader>
        <CardContent className="grid items-start gap-6 sm:grid-cols-2 sm:gap-x-6">
          {parsed.map(({ field, value }) => {
            const id = `investment-setting-${field.key}`;
            const error = value === null;
            return (
              <div key={field.key} className="flex min-w-0 flex-col gap-2 text-start">
                <Label htmlFor={id}>{t(`fields.${field.key}.label`)}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id={id}
                    type="number"
                    inputMode="decimal"
                    min={bound(field, field.min)}
                    max={bound(field, field.max)}
                    step={field.step}
                    value={values[field.key]}
                    onChange={(e) => update(field.key, e.target.value)}
                    aria-invalid={error}
                    className="w-32"
                  />
                  <span className="text-muted-foreground text-sm">
                    {t(`units.${field.unit}`)}
                  </span>
                </div>
                {error ? (
                  <p role="alert" className="text-destructive text-xs">
                    {t("outOfRange", {
                      min: bound(field, field.min),
                      max: bound(field, field.max),
                      unit: t(`units.${field.unit}`),
                    })}
                  </p>
                ) : (
                  <p className="text-muted-foreground text-xs">
                    {t(`fields.${field.key}.hint`)}{" "}
                    {t("defaultValue", {
                      value: bound(field, DEFAULT_INVESTMENT_SETTINGS[field.key]),
                      unit: t(`units.${field.unit}`),
                    })}
                  </p>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={isSaving || invalid}>
          {isSaving && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
          {tActions("saveChanges")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isSaving || atDefaults}
          onClick={() => {
            setSaved(false);
            setValues(defaults);
          }}
        >
          <RotateCcw className="me-2 h-4 w-4" />
          {t("resetDefaults")}
        </Button>
        {saved && (
          <span className="text-muted-foreground flex items-center gap-1 text-sm">
            <Check className="h-4 w-4" />
            {tActions("saved")}
          </span>
        )}
        {saveError && (
          <p role="alert" className="text-destructive text-sm">
            {saveError}
          </p>
        )}
      </div>
    </form>
  );
}
