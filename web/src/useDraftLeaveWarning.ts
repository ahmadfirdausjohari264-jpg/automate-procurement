import { useEffect } from "react";

export function useDraftLeaveWarning(hasDirtyDraft: boolean) {
  useEffect(() => {
    if (!hasDirtyDraft) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDirtyDraft]);

  return (dirty: boolean) =>
    !dirty || window.confirm("You have unsaved email draft changes. Leave without saving?");
}
