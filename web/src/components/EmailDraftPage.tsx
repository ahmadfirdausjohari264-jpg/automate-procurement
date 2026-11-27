import GenerateEmailView from "./GenerateEmailView";
import type { Job } from "../types";

export default function EmailDraftPage({
  job,
  onBack,
  onJobUpdated,
}: {
  job: Job;
  onBack: () => void;
  onJobUpdated: (job: Job) => void;
}) {
  return (
    <GenerateEmailView
      job={job}
      onBack={onBack}
      onJobUpdated={onJobUpdated}
    />
  );
}
