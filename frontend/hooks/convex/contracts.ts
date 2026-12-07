"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

export function useContracts() {
  return useQuery(api.contracts.list);
}

export function useContractsSummary() {
  return useQuery(api.contracts.summary);
}

export function useContractDetail(contractId: Id<"contracts"> | null) {
  return useQuery(
    api.contracts.detail,
    contractId ? { contractId } : "skip",
  );
}

export function useConfirmContract() {
  return useMutation(api.contracts.confirm);
}

export function useDismissContract() {
  return useMutation(api.contracts.dismiss);
}

export function useRestoreContract() {
  return useMutation(api.contracts.restore);
}

export function useUpdateContractOverrides() {
  return useMutation(api.contracts.updateOverrides);
}

export function useMarkContractCancelled() {
  return useMutation(api.contracts.markCancelled);
}

export function useCreateManualContract() {
  return useMutation(api.contracts.createManual);
}

export function useDeleteManualContract() {
  return useMutation(api.contracts.deleteManual);
}

export function useRequestContractRedetect() {
  return useMutation(api.contracts.requestRedetect);
}

export function useContractSuggestions() {
  return useQuery(api.contracts.suggestions);
}

export function useMergeContracts() {
  return useMutation(api.contracts.merge);
}

export function useSplitContractTransactions() {
  return useMutation(api.contracts.splitTransactions);
}

export function useLinkContractLoan() {
  return useMutation(api.contracts.linkLoan);
}

export function useUnlinkContractLoan() {
  return useMutation(api.contracts.unlinkLoan);
}
