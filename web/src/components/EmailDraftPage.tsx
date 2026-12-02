import GenerateEmailView from "./GenerateEmailView";
import type { Job } from "../types";

export default function EmailDraftPage({
  job,
  onBack,
  onJobUpdated,
  onDirtyChange,
}: {
  job: Job;
  onBack: () => void;
  onJobUpdated: (job: Job) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  return (
    <GenerateEmailView
      job={job}
      onBack={onBack}
      onJobUpdated={onJobUpdated}
      onDirtyChange={onDirtyChange}
    />
  );
}
