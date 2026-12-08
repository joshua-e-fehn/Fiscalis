"use client";

/**
 * The shell of a row's detail drawer, from the metals vault
 * (MetalDetailSlideOver) and shared with the subcategory pages' holdings
 * (HoldingDetailSlideOver): a right-hand sheet with a title, a subtitle
 * and a badge, whose sections stagger in. Sections and label/value rows
 * are the pieces both drawers are built of.
 */

import type { ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/shadcn/sheet";
import { Separator } from "@/components/ui/shadcn/separator";
import {
  StaggerContainer,
  StaggerItem,
} from "@/components/atomic/atoms/metals";

export function DetailSlideOver({
  isOpen,
  onClose,
  title,
  subtitle,
  badge,
  children,
  footer,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Beside the title (a metal, a provider) */
  badge?: ReactNode;
  /** The sections, staggered in */
  children: ReactNode;
  /** After the sections, not staggered (dialogs the drawer opens) */
  footer?: ReactNode;
}) {
  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="sm:max-w-lg overflow-y-auto">
        <SheetHeader>
          <div className="flex items-start justify-between">
            <div className="flex-1 pe-4">
              <SheetTitle className="text-xl">{title}</SheetTitle>
              {subtitle && (
                <p className="text-sm text-muted-foreground mt-0.5">
                  {subtitle}
                </p>
              )}
            </div>
            {badge}
          </div>
        </SheetHeader>

        <StaggerContainer className="contents">{children}</StaggerContainer>

        {footer}
      </SheetContent>
    </Sheet>
  );
}

/** A staggered section; with a title, a separator and a heading above it. */
export function DetailSection({
  title,
  separated = true,
  children,
}: {
  title?: string;
  /** A separator above (the first section after the summary has none) */
  separated?: boolean;
  children: ReactNode;
}) {
  return (
    <StaggerItem>
      {separated && <Separator className="my-6" />}
      <div className="space-y-4">
        {title && (
          <h3 className="font-medium text-sm text-muted-foreground uppercase tracking-wider">
            {title}
          </h3>
        )}
        {children}
      </div>
    </StaggerItem>
  );
}

/** A label above its value, for a two-column grid. */
export function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}

/** A label and its value on one line. */
export function DetailRowFull({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-sm text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
