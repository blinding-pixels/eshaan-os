import { useCallback, useEffect, useState } from 'react';

import {
  createAutomationRule,
  deleteAutomationRule,
  listAutomationRules,
  listAutomationRuns,
  updateAutomationRule,
} from '../services/hubContractApi';

interface UseAutomationRuntimeParams {
  accessToken: string;
  projectId: string;
}

export const useAutomationRuntime = ({ accessToken, projectId }: UseAutomationRuntimeParams) => {
  const [automationRules, setAutomationRules] = useState<
    Array<{ automation_rule_id: string; name: string; enabled: boolean; trigger_json: Record<string, unknown>; actions_json: unknown[] }>
  >([]);
  const [automationRuns, setAutomationRuns] = useState<
    Array<{ automation_run_id: string; automation_rule_id: string; status: string; started_at: string; finished_at: string | null }>
  >([]);

  const refreshToolsData = useCallback(async () => {
    const [nextAutomationRules, nextAutomationRuns] = await Promise.all([
      listAutomationRules(accessToken, projectId),
      listAutomationRuns(accessToken, projectId),
    ]);
    setAutomationRules(nextAutomationRules);
    setAutomationRuns(nextAutomationRuns);
  }, [accessToken, projectId]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([listAutomationRules(accessToken, projectId), listAutomationRuns(accessToken, projectId)]).then(
      ([nextAutomationRules, nextAutomationRuns]) => {
        if (cancelled) {
          return;
        }
        setAutomationRules(nextAutomationRules);
        setAutomationRuns(nextAutomationRuns);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [accessToken, projectId]);

  const onCreateAutomationRule = useCallback(
    async (payload: {
      name: string;
      enabled: boolean;
      trigger_json: Record<string, unknown>;
      actions_json: unknown[];
    }) => {
      await createAutomationRule(accessToken, projectId, {
        name: payload.name,
        enabled: payload.enabled,
        trigger_json: payload.trigger_json,
        actions_json: payload.actions_json,
      });
      await refreshToolsData();
    },
    [accessToken, projectId, refreshToolsData],
  );

  const onUpdateAutomationRule = useCallback(
    async (
      ruleId: string,
      payload: {
        name?: string;
        enabled?: boolean;
        trigger_json?: Record<string, unknown>;
        actions_json?: unknown[];
      },
    ) => {
      await updateAutomationRule(accessToken, ruleId, payload);
      await refreshToolsData();
    },
    [accessToken, refreshToolsData],
  );

  const onDeleteAutomationRule = useCallback(
    async (ruleId: string) => {
      await deleteAutomationRule(accessToken, ruleId);
      await refreshToolsData();
    },
    [accessToken, refreshToolsData],
  );

  const onToggleAutomationRule = useCallback(
    async (ruleId: string, enabled: boolean) => {
      await updateAutomationRule(accessToken, ruleId, { enabled });
      await refreshToolsData();
    },
    [accessToken, refreshToolsData],
  );

  return {
    automationRules,
    automationRuns,
    onCreateAutomationRule,
    onDeleteAutomationRule,
    onToggleAutomationRule,
    onUpdateAutomationRule,
    refreshToolsData,
  };
};
