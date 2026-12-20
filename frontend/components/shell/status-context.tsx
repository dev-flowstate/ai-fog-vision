"use client";

import { createContext, useContext, type ReactNode } from "react";
import { usePoll } from "@/lib/hooks";
import type { ModelStatus, SystemStatus } from "@/lib/types";

interface StatusValue {
  system: SystemStatus | null;
  models: ModelStatus | null;
  online: boolean;
  error: string | null;
  refresh: () => void;
}

const StatusContext = createContext<StatusValue>({ system: null, models: null, online: false, error: null, refresh: () => {} });

export function StatusProvider({ children }: { children: ReactNode }) {
  const sys = usePoll<SystemStatus>("/api/system/status", 5000);
  const models = usePoll<ModelStatus>("/api/model/status", 30000);
  const value: StatusValue = {
    system: sys.data,
    models: models.data,
    online: sys.data != null && sys.error == null,
    error: sys.error,
    refresh: () => {
      sys.refresh();
      models.refresh();
    },
  };
  return <StatusContext.Provider value={value}>{children}</StatusContext.Provider>;
}

export const useStatus = () => useContext(StatusContext);
