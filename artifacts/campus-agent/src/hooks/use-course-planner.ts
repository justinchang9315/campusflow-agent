import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAgentWorkspaceQueryKey,
  getGetPlanningPreferencesQueryKey,
  getListCoursePlansQueryKey,
  useConfirmCoursePlan,
  useGenerateCoursePlans,
  useGetAgentWorkspace,
  useGetPlanningPreferences,
  useListCoursePlans,
  useModifyCoursePlan,
  useSavePlanningPreferences,
  type CoursePlan,
  type CoursePlanSet,
  type PlanningPreferencesInput,
  type StoredCoursePlan,
} from "@workspace/api-client-react";

/**
 * 選課規劃的前端狀態（11_18Agent.md §12）。
 *
 * 三件事集中在這裡，因為它們在每個元件裡都會重複出錯：
 *
 *   1. **expectedVersion 永遠從伺服器的最新回應取。** 前端不自己累加版本 ——
 *      另一個分頁改過之後，自己算的版本一定是錯的，而錯的版本會得到 409。
 *      每次寫入成功就重新抓 workspace，版本從那裡來。
 *
 *   2. **409 不是錯誤訊息，是「請先對齊」。** 收到 409 時重新抓一次伺服器
 *      狀態再告訴使用者，而不是只彈一個失敗提示（§5.4）。
 *
 *   3. **候選清單與方案一起回。** 產生方案的回應裡就有候選、排除理由與
 *      類別差額，所以存在本地 state；它們是那一次規劃的快照，不該
 *      各自再發一次請求去拿可能不一致的資料。
 */

export type PlannerSelection = { offeringId: string; locked: boolean };

export function useCoursePlanner(workspaceId: string) {
  const queryClient = useQueryClient();

  const workspaceQuery = useGetAgentWorkspace(workspaceId, {
    query: {
      queryKey: getGetAgentWorkspaceQueryKey(workspaceId),
      enabled: Boolean(workspaceId),
      refetchOnWindowFocus: true,
    },
  });

  const preferencesQuery = useGetPlanningPreferences(workspaceId, {
    query: {
      queryKey: getGetPlanningPreferencesQueryKey(workspaceId),
      enabled: Boolean(workspaceId),
      // 404 代表還沒設定過，是正常狀態，不要當成錯誤重試。
      retry: false,
    },
  });

  const plansQuery = useListCoursePlans(workspaceId, {
    query: {
      queryKey: getListCoursePlansQueryKey(workspaceId),
      enabled: Boolean(workspaceId),
    },
  });

  const savePreferences = useSavePlanningPreferences();
  const generate = useGenerateCoursePlans();
  const modify = useModifyCoursePlan();
  const confirm = useConfirmCoursePlan();

  /** 最後一次規劃的完整結果（候選、排除、差額、目標學分的理由）。 */
  const [planSet, setPlanSet] = useState<CoursePlanSet | null>(null);
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const workspace = workspaceQuery.data ?? null;
  const version = workspace?.version ?? null;

  const refreshWorkspace = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: getGetAgentWorkspaceQueryKey(workspaceId),
    });
  }, [queryClient, workspaceId]);

  /** 409 的統一處理：先對齊伺服器，再用同一句話說明發生什麼事。 */
  const handleWriteError = useCallback(
    (err: unknown, fallback: string) => {
      refreshWorkspace();
      const status = (err as { status?: number } | null)?.status;
      if (status === 409) {
        setError(
          "這個工作區剛剛在別的分頁被更新過。畫面已重新對齊伺服器狀態，請再試一次。",
        );
        return;
      }
      if (status === 404) {
        setError(
          "工作區已經到期或被清除，私人修課摘要不在了。需要繼續規劃請重新上傳修課資料。",
        );
        return;
      }
      setError(fallback);
    },
    [refreshWorkspace],
  );

  /** 已存在的方案：產生後的快照優先，否則用伺服器上的清單。 */
  const storedPlans: StoredCoursePlan[] = useMemo(() => {
    if (planSet) return planSet.plans;
    return plansQuery.data?.plans ?? [];
  }, [planSet, plansQuery.data]);

  const activePlan: CoursePlan | null = useMemo(() => {
    if (storedPlans.length === 0) return null;
    const found = storedPlans.find(
      (entry) => entry.plan.planId === activePlanId,
    );
    return (found ?? storedPlans[0]!).plan;
  }, [storedPlans, activePlanId]);

  return {
    workspace,
    version,
    isLoadingWorkspace: workspaceQuery.isLoading,
    workspaceError: workspaceQuery.isError,

    preferences: preferencesQuery.data ?? null,
    isLoadingPreferences: preferencesQuery.isLoading,
    /** 404 不是錯誤，是「還沒填」。 */
    needsPreferences:
      !preferencesQuery.isLoading && preferencesQuery.data === undefined,

    planSet,
    plans: storedPlans,
    activePlan,
    setActivePlanId,

    error,
    dismissError: () => setError(null),

    isSaving: savePreferences.isPending,
    isGenerating: generate.isPending,
    isModifying: modify.isPending,
    isConfirming: confirm.isPending,

    /** 存規劃條件。欄位錯誤由伺服器逐欄回報，交給呼叫端顯示在欄位旁。 */
    submitPreferences: (
      input: Omit<PlanningPreferencesInput, "expectedVersion">,
      handlers: {
        onSuccess?: () => void;
        onFieldErrors?: (errors: Array<{ field: string; message: string }>) => void;
      } = {},
    ) => {
      if (version === null) return;
      setError(null);
      savePreferences.mutate(
        { id: workspaceId, data: { ...input, expectedVersion: version } },
        {
          onSuccess: () => {
            refreshWorkspace();
            void queryClient.invalidateQueries({
              queryKey: getGetPlanningPreferencesQueryKey(workspaceId),
            });
            handlers.onSuccess?.();
          },
          onError: (err) => {
            const body = (err as { data?: unknown } | null)?.data as
              | { errors?: Array<{ field: string; message: string }> }
              | undefined;
            if (body?.errors && body.errors.length > 0) {
              refreshWorkspace();
              handlers.onFieldErrors?.(body.errors);
              return;
            }
            handleWriteError(err, "規劃條件沒有存成功，請再試一次。");
          },
        },
      );
    },

    /** 產生 Plan A／B／C。lockedOfferingIds 讓重排不會動到鎖定的課。 */
    generatePlans: (lockedOfferingIds: string[] = []) => {
      if (version === null) return;
      setError(null);
      generate.mutate(
        { id: workspaceId, data: { expectedVersion: version, lockedOfferingIds } },
        {
          onSuccess: (data) => {
            setPlanSet(data);
            setActivePlanId(data.plans[0]?.plan.planId ?? null);
            refreshWorkspace();
            void queryClient.invalidateQueries({
              queryKey: getListCoursePlansQueryKey(workspaceId),
            });
          },
          onError: (err) => {
            handleWriteError(err, "沒有產生出方案，請確認規劃條件後再試一次。");
          },
        },
      );
    },

    /**
     * 送出修改後的選課並重新驗證。
     *
     * 回傳的方案可能 validation.passed === false —— 那不是失敗，而是
     * 系統把衝堂或超修告訴學生，由他決定要移除哪一門（§12.2）。
     */
    applySelection: (
      planId: string,
      selection: PlannerSelection[],
      handlers: {
        onSuccess?: (plan: CoursePlan) => void;
        /** 失敗的說明已經寫進 error；這個 callback 只是讓呼叫端收手。 */
        onError?: () => void;
      } = {},
    ) => {
      if (version === null || selection.length === 0) {
        handlers.onError?.();
        return;
      }
      setError(null);
      modify.mutate(
        { id: workspaceId, planId, data: { expectedVersion: version, selection } },
        {
          onSuccess: (entry) => {
            setPlanSet((current) =>
              current
                ? {
                    ...current,
                    plans: [
                      entry,
                      ...current.plans.filter(
                        (item) => item.plan.planId !== entry.plan.planId,
                      ),
                    ],
                  }
                : current,
            );
            setActivePlanId(entry.plan.planId);
            refreshWorkspace();
            void queryClient.invalidateQueries({
              queryKey: getListCoursePlansQueryKey(workspaceId),
            });
            handlers.onSuccess?.(entry.plan);
          },
          onError: (err) => {
            handleWriteError(err, "修改沒有套用成功，請重新整理後再試一次。");
            handlers.onError?.();
          },
        },
      );
    },

    /** 確認方案。有 blocking 警告時伺服器會回 409 並說明原因。 */
    confirmActivePlan: (
      planId: string,
      handlers: { onSuccess?: () => void } = {},
    ) => {
      if (version === null) return;
      setError(null);
      confirm.mutate(
        { id: workspaceId, planId, data: { expectedVersion: version } },
        {
          onSuccess: (entry) => {
            setPlanSet((current) =>
              current
                ? {
                    ...current,
                    plans: current.plans.map((item) =>
                      item.plan.planId === entry.plan.planId
                        ? entry
                        : { ...item, status: "SUPERSEDED" as const },
                    ),
                  }
                : current,
            );
            refreshWorkspace();
            void queryClient.invalidateQueries({
              queryKey: getListCoursePlansQueryKey(workspaceId),
            });
            handlers.onSuccess?.();
          },
          onError: (err) => {
            const status = (err as { status?: number } | null)?.status;
            if (status === 409) {
              refreshWorkspace();
              setError(
                "這份方案還有必須先解決的問題（衝堂、超過學分上限或重複修課），所以不能確認。請依下方警告調整後再試。",
              );
              return;
            }
            handleWriteError(err, "確認沒有成功，請重新整理後再試一次。");
          },
        },
      );
    },
  };
}
